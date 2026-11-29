import fs from 'node:fs';
import path from 'node:path';
import { guardedFetch } from './urlguard.js';
import { steering } from './signals/calls.js';
import { ALIASES } from './market/index.js';
// The engine: every tick, for each board that is ON, check its signals, fire triggers,
// run actions, then watch open positions (stop loss, take profit steps, trailing stop,
// paper liquidation).
import crypto from 'node:crypto';
import { evaluateSignal, SIGNAL_KINDS, JUDGE_SYSTEM, judgePrompt } from './signals/index.js';
import { CALLS_SYSTEM, callsPrompt, cleanCalls, sanitizeLevels, describeCall } from './signals/calls.js';
import { makeBroker, BrokerError } from './brokers/index.js';
import { resolveAsset } from './market/index.js';
import { complete, parseJson } from './ai/index.js';
import { uid } from './store.js';
import { normalizeSchedule } from './board.js';
import { trace, traced, withTrace, traceContext, usageOf, redactUrl } from './audit.js';

export const PAPER_ACCOUNT = { id: 'paper', name: 'Paper trading', platform: 'paper', config: { startBalance: 10000 } };
const HOLD_MS = 60 * 60 * 1000; // a matching post counts as "true" for an hour when combined with other signals

export class Engine {
  constructor({ store, box, market, catalog = null, emit = () => {}, fetchImpl = fetch, now = () => Date.now(), readsFile = null }) {
    this.store = store; this.box = box; this.market = market; this.catalog = catalog; this.emit = emit; this.fetch = fetchImpl; this.now = now;
    this.brokers = new Map(); this.verdicts = new Map(); this.aiMeta = new Map(); this.busy = new Set(); this.timer = null; this.lastSync = 0;
    // the AI's reading of each post is kept on disk, so a backtest run again (even after a restart) does not pay to read it again
    this.readsFile = readsFile;
    if (readsFile) {
      try {
        const j = JSON.parse(fs.readFileSync(readsFile, 'utf8'));
        for (const [k, e] of Object.entries(j.entries || {})) { this.verdicts.set(k, e.v); if (e.m) this.aiMeta.set(k, e.m); }
      } catch {}
    }
  }
  static READS_MAX = 20000;
  // AI reads of posts in the last hour (not counted in backtests, which read each post once and keep it)
  // webhook alerts have a budget of their own (a quarter of it): anyone holding one webhook address cannot use up
  // the reads every other board needs (OWASP LLM10, ASI08)
  aiBudget(kind) {
    if (this.dryRun) return;
    const all = Number(this.settings.maxAiReadsPerHour ?? 300);
    if (!(all > 0)) return;
    const hook = kind === 'webhook';
    const max = hook ? Math.max(10, Math.round(all / 4)) : all;
    const now = Date.now();
    const k = hook ? 'aiTimesHook' : 'aiTimes';
    const list = this[k] = (this[k] || []).filter((t) => now - t < 3600000);
    if (list.length >= max) {
      if (!this.aiCapLogged || now - this.aiCapLogged > 600000) { this.aiCapLogged = now; trace({ type: 'ai', level: 'error', title: 'AI budget reached: posts are not read', text: `${max} AI reads in the last hour (Settings → Safety). New posts wait until the hour has passed.`, data: { limit: max } }); }
      throw new Error(`AI budget reached (${max} reads an hour${hook ? ' for webhook alerts' : ''}, Settings → Safety): the post was not read`);
    }
    list.push(now);
  }
  // addresses written in blocks (feed URLs, notification webhooks) go through the SSRF guard
  blockFetch() { return guardedFetch(tracedFetch(this.fetch), { allowPrivate: () => this.settings.allowPrivateUrls === true }); }
  #remember(key, v, meta) {
    this.verdicts.delete(key); this.verdicts.set(key, v);
    if (meta) { this.aiMeta.delete(key); this.aiMeta.set(key, meta); }
    while (this.verdicts.size > Engine.READS_MAX) { const k = this.verdicts.keys().next().value; this.verdicts.delete(k); this.aiMeta.delete(k); }
    if (!this.readsFile) return;
    clearTimeout(this.readsTimer);
    this.readsTimer = setTimeout(() => this.saveReads(), 2000);
    this.readsTimer.unref?.();
  }
  saveReads() {
    if (!this.readsFile) return;
    clearTimeout(this.readsTimer);
    const entries = {};
    for (const [k, v] of this.verdicts) { const m = this.aiMeta.get(k); entries[k] = m ? { v, m: { provider: m.provider, model: m.model, usage: m.usage, readMs: m.readMs, droppedByFilters: m.droppedByFilters } } : { v }; }
    try {
      fs.mkdirSync(path.dirname(this.readsFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.readsFile + '.tmp', JSON.stringify({ v: 1, entries }), { mode: 0o600 });
      fs.renameSync(this.readsFile + '.tmp', this.readsFile);
    } catch (e) { console.error('[engine] cannot save the AI readings:', e.message); }
  }
  // the reading model is part of the key: switching models reads the posts again
  readModel() { const p = this.provider(this.settings.judgeProviderId); return p ? `${p.type}:${p.model}` : ''; }
  judgeKey(statement, item) { return crypto.createHash('sha1').update(this.readModel() + '\u0000' + statement + '\u0000' + item.id + item.text).digest('hex'); }
  callsKey(item, cfg = {}) { return crypto.createHash('sha1').update(this.readModel() + '\u0000calls\u0000' + JSON.stringify([cfg.assets || [], cfg.sides || [], cfg.minConfidence]) + item.id + item.text).digest('hex'); }
  readingKnown(item, cfg) { return this.verdicts.has(cfg.mode === 'calls' ? this.callsKey(item, cfg) : this.judgeKey(cfg.statement, item)); }
  get db() { return this.store.data; }
  get settings() { return this.db.settings; }

  start() {
    if (this.timer) return;
    const loop = async () => {
      try { await this.tick(); } catch (e) { console.error('[engine]', e); }
      this.timer = setTimeout(loop, Math.max(5, Number(this.settings.tickSeconds) || 15) * 1000);
    };
    this.timer = setTimeout(loop, 1000);
  }
  stop() { clearTimeout(this.timer); this.timer = null; this.saveReads(); }

  async tick() {
    for (const b of this.db.boards.filter((x) => x.status === 'on')) await this.runBoard(b).catch((e) => this.log(b, 'error', 'Board error', e.message));
    await withTrace({ boardId: undefined, nodeId: undefined }, () => this.monitor());
    this.store.save();
  }

  // ----------------------------------------------------------- providers, brokers, judge
  provider(id) {
    const p = this.db.providers.find((x) => x.id === (id || this.settings.defaultProviderId)) || this.db.providers[0];
    if (!p) return null;
    return { type: p.type, model: p.model, ...p.config, ...(this.box.open(p.secrets) || {}) };
  }
  account(id) {
    if (!id || id === 'paper') return PAPER_ACCOUNT;
    const a = this.db.accounts.find((x) => x.id === id);
    if (!a) throw new BrokerError('Trading account not found: ' + id);
    return a;
  }
  broker(id) {
    const a = this.account(id);
    const key = a.id + ':' + (a.updatedAt || 0);
    if (!this.brokers.has(key)) {
      const full = { ...a, secrets: this.box.open(a.secrets) || {} };
      this.brokers.set(key, tracedBroker(makeBroker(full, { db: this.db, market: this.market, catalog: this.catalog, save: () => this.store.save(), fetchImpl: this.fetch }), a));
    }
    return this.brokers.get(key);
  }
  forgetBroker(id) { for (const k of this.brokers.keys()) if (k.startsWith(id + ':')) this.brokers.delete(k); }

  async judge(statement, item) {
    const key = this.judgeKey(statement, item);
    const steer = steering(item.text) || steering(item.context) || steering(item.author);
    if (steer) { const v = { match: false, reason: `Not read: the post tries to give the AI instructions (“${steer}”)`, steering: true }; trace({ type: 'ai', level: 'warn', title: 'Post looks like a prompt injection: ignored', text: v.reason, data: { purpose: 'statement', statement, post: aiPost(item), steering: steer } }); return v; }
    if (this.verdicts.has(key)) { const v = this.verdicts.get(key); const bt = traceContext().source === 'backtest'; trace({ type: 'ai', level: bt ? 'info' : 'debug', title: `AI: ${v.match ? 'the post says it' : 'the post does not say it'}${bt ? '' : ' (already read)'}`, text: v.reason, data: { purpose: 'statement', statement, post: aiPost(item), cached: true, verdict: v, ...(this.aiMeta.get(key) || {}) } }); return v; }
    const p = this.provider(this.settings.judgeProviderId);
    if (!p) throw new Error('Reading posts needs an AI provider (Settings → AI providers)');
    if (traceContext().source !== 'backtest') this.aiBudget(item.author === 'webhook' ? 'webhook' : undefined);
    const prompt = judgePrompt(statement, item);
    const t0 = Date.now();
    let r;
    try { r = await complete(p, { system: JUDGE_SYSTEM, messages: [{ role: 'user', content: prompt }], json: true, maxTokens: 200 }, this.fetch); }
    catch (e) { trace({ type: 'ai', level: 'error', title: 'AI read failed', text: e.message, ms: Date.now() - t0, data: { purpose: 'statement', provider: p.type, model: p.model, statement, post: aiPost(item), error: e.message } }); throw e; }
    const j = parseJson(r.text);
    const v = { match: j.match === true || j.match === 'true', reason: String(j.reason || '').slice(0, 300) };
    const meta = { provider: p.type, model: p.model, usage: usageOf(r.usage), readMs: Date.now() - t0, answer: r.text };
    trace({ type: 'ai', level: 'info', title: `AI: ${v.match ? 'the post says it' : 'the post does not say it'}`, text: v.reason, ms: Date.now() - t0, data: { purpose: 'statement', provider: p.type, model: p.model, usage: usageOf(r.usage), statement, post: aiPost(item), prompt, answer: r.text, verdict: v } });
    this.#remember(key, v, meta);
    return v;
  }
  // An AI reads one post and returns the trade calls in it (cached per post)
  async extract(item, cfg = {}) {
    const key = this.callsKey(item, cfg);
    const steer = steering(item.text) || steering(item.context) || steering(item.author);
    if (steer) { const v = { calls: [], reason: `Not followed: the post tries to give the AI instructions (“${steer}”)`, steering: true }; trace({ type: 'ai', level: 'warn', title: 'Post looks like a prompt injection: ignored', text: v.reason, data: { purpose: 'calls', post: aiPost(item), steering: steer } }); return v; }
    if (this.verdicts.has(key)) { const v = this.verdicts.get(key); const bt = traceContext().source === 'backtest'; trace({ type: 'ai', level: bt ? 'info' : 'debug', title: `${v.calls.length ? `AI found ${v.calls.length} trade call${v.calls.length > 1 ? 's' : ''}` : 'AI: no trade call'}${bt ? '' : ' (already read)'}`, text: v.calls.length ? v.calls.map(describeCall).join(' + ') : v.reason, data: { purpose: 'calls', post: aiPost(item), cached: true, kept: v.calls, reason: v.reason, ...(this.aiMeta.get(key) || {}) } }); return v; }
    const p = this.provider(this.settings.judgeProviderId);
    if (!p) throw new Error('Reading trade calls needs an AI provider (Settings → AI providers)');
    if (traceContext().source !== 'backtest') this.aiBudget(cfg.kind);
    let j, r;
    const prompt = callsPrompt(item, cfg);
    const t0 = Date.now();
    for (let attempt = 0; ; attempt++) {
      try { r = await complete(p, { system: CALLS_SYSTEM, messages: [{ role: 'user', content: prompt }], json: true, maxTokens: 700 }, this.fetch); }
      catch (e) { trace({ type: 'ai', level: 'error', title: 'AI read failed', text: e.message, ms: Date.now() - t0, data: { purpose: 'calls', provider: p.type, model: p.model, post: aiPost(item), error: e.message } }); throw e; }
      try { j = parseJson(r.text); break; } catch (e) {
        trace({ type: 'ai', level: 'warn', title: 'AI answer not in the expected format', text: attempt ? 'giving up' : 'asking again', data: { purpose: 'calls', provider: p.type, model: p.model, answer: r.text } });
        // twice unreadable: fail closed (no trade), remembered so it is not paid for again at every check
        if (attempt) { const v = { calls: [], reason: 'Not followed: the AI answer could not be read', unreadable: true }; trace({ type: 'ai', level: 'warn', title: 'AI answer unreadable: post not followed', text: String(r?.text || '').slice(0, 200), data: { purpose: 'calls', post: aiPost(item) } }); this.#remember(key, v, { provider: p.type, model: p.model }); return v; }
      }
    }
    const v = { calls: cleanCalls(j, cfg, `${item.text}\n${item.context || ''}`, ALIASES), reason: String(j.reason || '').slice(0, 300) };
    if (cleanCalls.ungrounded) v.reason = `${v.reason}${v.reason ? ' · ' : ''}${cleanCalls.ungrounded} call(s) dropped: the post does not name that asset`.slice(0, 400);
    const raw = Array.isArray(j?.calls) ? j.calls.length : 0;
    const meta = { provider: p.type, model: p.model, usage: usageOf(r.usage), readMs: Date.now() - t0, answer: r.text, droppedByFilters: Math.max(0, raw - v.calls.length) };
    trace({ type: 'ai', level: 'info', title: v.calls.length ? `AI found ${v.calls.length} trade call${v.calls.length > 1 ? 's' : ''}` : 'AI: no trade call', text: v.calls.length ? v.calls.map(describeCall).join(' + ') : v.reason, ms: Date.now() - t0, data: { purpose: 'calls', provider: p.type, model: p.model, usage: usageOf(r.usage), post: aiPost(item), filters: { assets: cfg.assets, sides: cfg.sides, minConfidence: cfg.minConfidence ?? 0.7 }, prompt, answer: r.text, kept: v.calls, droppedByFilters: Math.max(0, raw - v.calls.length), reason: v.reason } });
    this.#remember(key, v, meta);
    return v;
  }
  xSource() {
    const sec = this.box.open(this.settings.secrets?.x) || {};
    return { source: this.settings.xSource || null, bearerToken: sec.bearerToken, twitterapiKey: sec.twitterapiKey, rssTemplate: this.settings.xRssTemplate };
  }
  signalCtx() {
    const ig = this.box.open(this.settings.secrets?.instagram) || {};
    return { settings: this.settings, market: this.market, catalog: this.catalog, fetch: tracedFetch(this.fetch), blockFetch: this.blockFetch(), judge: (s, i) => this.judge(s, i), extract: (i, c) => this.extract(i, c), x: this.xSource(), instagram: { sessionId: ig.sessionId, rssTemplate: this.settings.instagramRssTemplate }, now: this.now() };
  }

  // ----------------------------------------------------------- one board
  async runBoard(board, opts = {}) {
    const run = 'r' + this.now().toString(36) + Math.random().toString(36).slice(2, 5);
    return withTrace({ boardId: board.id, run, nodeId: undefined, source: opts.test ? 'test' : traceContext().source }, () => this.#runBoard(board, opts, run));
  }
  async #runBoard(board, { test = false } = {}, run) {
    // one real run of a board at a time; a test run neither waits for it nor releases it (two real runs could
    // both see "not long yet" and open two positions)
    if (!test) { if (this.busy.has(board.id)) return null; this.busy.add(board.id); }
    const now = this.now();
    const t0 = Date.now();
    const report = { at: now, signals: [], triggers: [], actions: [] };
    try {
      const nodes = test ? structuredClone(board.nodes) : board.nodes;
      const ctx = this.signalCtx();
      const results = new Map();
      let checkedAny = false;
      for (const s of nodes.filter((n) => n.type === 'signal')) {
        let r;
        const was = s.state?.value;
        const prevErr = s.state?.error || null;
        const c0 = Date.now();
        await withTrace({ nodeId: s.id }, async () => {
          try { r = await evaluateSignal(s, ctx, { test }); if (!r.skipped) s.state.error = null; }
          catch (e) { r = { value: false, event: false, error: e.message, detail: e.message }; s.state.error = e.message; }
          if (!r.skipped) { checkedAny = true; traceHealth(s, r, prevErr, now); traceCheck(s, r, was, Date.now() - c0); }
        });
        if (!r.skipped) { s.state.detail = r.detail; s.state.value = r.value; s.state.lastCheck = now; }
        const ev = SIGNAL_KINDS[s.config.kind]?.event;
        const isCalls = s.config.mode === 'calls';
        const held = ev && !isCalls && s.state.lastMatch && now - s.state.lastMatch.matchedAt < HOLD_MS;
        results.set(s.id, { ...r, value: r.value || !!held, isEvent: ev, isCalls });
        report.signals.push({ id: s.id, title: s.title, mode: s.config.mode, value: r.value, detail: r.detail, error: r.error, evidence: r.evidence, calls: test ? r.calls : undefined, checked: test && r.checked ? r.checked.map((c) => ({ text: c.item.text.slice(0, 300), url: c.item.url, at: c.item.at, match: c.match, reason: c.reason, calls: c.calls })) : undefined, latest: s.state.latest });
        if (!test && r.event && r.value) {
          if (isCalls) for (const call of r.calls || []) this.log(board, 'call', s.title, describeCall(call), { nodeId: s.id, call, evidence: { text: call.post.text, url: call.post.url, at: call.post.at } });
          else this.log(board, 'signal', s.title, r.detail, { nodeId: s.id, evidence: r.evidence });
        }
        const netErr = r.error && /timed out|connection|network|DNS|host not found|unreachable|reset|refused|no answer|fetch failed/i.test(r.error);
        if (!test && r.error && s.state.lastLoggedError !== r.error && (!netErr || (s.state.failCount || 0) >= 3)) { s.state.lastLoggedError = r.error; this.log(board, 'error', s.title, netErr ? `${r.error} (${s.state.failCount} checks in a row)` : r.error, { nodeId: s.id }); }
        if (!test && !r.error && !r.skipped) s.state.lastLoggedError = null;
      }
      for (const t of nodes.filter((n) => n.type === 'trigger')) {
        const inputs = board.edges.filter((e) => e.to === t.id).map((e) => results.get(e.from)).filter(Boolean);
        const fire = this.evalTrigger(t, inputs, now, test);
        const why = test ? t.state?.whyTest : t.state.why;
        const ins = board.edges.filter((e) => e.to === t.id).map((e) => { const n = board.nodes.find((x) => x.id === e.from); const r = results.get(e.from); return { block: n?.title, value: !!r?.value, new: !!r?.event, calls: r?.calls?.length || 0 }; });
        if (fire || checkedAny || !ins.length) trace({ type: 'trigger', nodeId: t.id, level: fire ? 'event' : 'debug', title: fire ? `${t.title}: fires` : `${t.title}: does not fire`, text: why, data: { when: t.config.when, mode: t.config.mode, logic: t.config.logic, inputs: ins, status: t.state.status, fires: t.state.fires || 0 } });
        report.triggers.push({ id: t.id, title: t.title, fire, status: t.state.status });
        if (!fire) continue;
        const evidence = inputs.find((r) => r.evidence)?.evidence;
        const calls = inputs.flatMap((r) => r.calls || []);
        if (test) { report.actions.push(...board.edges.filter((e) => e.from === t.id).map((e) => ({ id: e.to, wouldRun: true, calls: calls.length ? calls.map(describeCall) : undefined }))); continue; }
        const names = board.edges.filter((e) => e.to === t.id).map((e) => board.nodes.find((n) => n.id === e.from)?.title).filter(Boolean);
        this.log(board, 'trigger', names.length ? `When ${names.join(names.length > 1 && t.config.logic === 'any' ? ' or ' : ' and ')}` : t.title, `Fired (${t.state.fires} time${t.state.fires > 1 ? 's' : ''})`, { nodeId: t.id });
        for (const e of board.edges.filter((x) => x.from === t.id)) {
          const a = board.nodes.find((n) => n.id === e.to);
          if (!a) continue;
          if (a.config.kind === 'follow') {
            if (!calls.length) { a.state.result = 'Fired without a trade call: nothing to follow'; this.log(board, 'blocked', a.title, 'This action follows trade calls; connect it to a “trade calls” signal'); continue; }
            for (const call of calls) report.actions.push(await withTrace({ nodeId: a.id }, () => this.runAction(board, a, { trigger: t, evidence: { text: call.post?.text, url: call.post?.url, at: call.post?.at }, call })));
          } else report.actions.push(await withTrace({ nodeId: a.id }, () => this.runAction(board, a, { trigger: t, evidence })));
        }
      }
      if (!test) { board.lastRun = now; this.emit({ type: 'board', board }); }
      const fired = report.triggers.filter((x) => x.fire).length;
      const checked = report.signals.length;
      const errors = report.signals.some((x) => x.error);
      if (fired || report.actions.length || errors || test) trace({ type: 'run', level: fired || report.actions.length || errors ? 'info' : 'debug', title: test ? 'Test run' : `Run: ${fired ? `${fired} trigger${fired > 1 ? 's' : ''} fired` : 'nothing to do'}`, text: `${checked} signal${checked === 1 ? '' : 's'} checked${report.signals.filter((x) => x.error).length ? `, ${report.signals.filter((x) => x.error).length} with an error` : ''}, ${report.actions.length} action${report.actions.length === 1 ? '' : 's'} run`, ms: Date.now() - t0, data: { signals: report.signals.map((x) => ({ block: x.title, value: !!x.value, detail: x.detail, error: x.error })), triggers: report.triggers.map((x) => ({ block: x.title, fired: x.fire, status: x.status })), actions: report.actions.map((x) => ({ id: x?.id, ok: x?.ok, error: x?.error, skipped: x?.skipped })) } });
      return report;
    } finally { if (!test) this.busy.delete(board.id); }
  }

  evalTrigger(t, inputs, now, test = false) {
    const c = t.config;
    const st = test ? structuredClone(t.state || {}) : (t.state ||= {});
    if (!test) t.state = st;
    const why = (w) => { st.why = w; if (test) (t.state ||= {}).whyTest = w; };
    if (st.status === 'done') { why('Already acted (it acts once); reset it to arm it again'); return false; }
    if (c.from && now < Date.parse(c.from)) { st.status = 'scheduled'; why(`Waits until ${new Date(c.from).toLocaleString('en-GB')}`); return false; }
    if (c.until && now > Date.parse(c.until)) { st.status = 'expired'; why(`Its window ended at ${new Date(c.until).toLocaleString('en-GB')}`); return false; }
    const cond = !inputs.length ? true : c.logic === 'any' ? inputs.some((r) => r.value) : inputs.every((r) => r.value);
    const anyEvent = inputs.some((r) => r.event);
    let fire = false;
    const notTrue = () => `${inputs.filter((r) => !r.value).length} of ${inputs.length} signal${inputs.length > 1 ? 's' : ''} not true${c.logic === 'any' ? ' (needs any)' : ''}`;
    if (c.mode === 'schedule') {
      // starts with the next slot after the board was switched on
      if (!st.armedAt) st.armedAt = now;
      const due = scheduleDue(c.schedule, Math.max(st.lastSlot || 0, st.armedAt), now);
      if (due) { st.lastSlot = now; fire = cond; why(cond ? 'Its scheduled time came' : `Its scheduled time came, but ${notTrue()}: skipped this time`); }
      else { const nx = nextSlot(c.schedule, now); why(`Next scheduled time: ${nx ? new Date(nx).toLocaleString('en-GB') : 'none'}`); }
    } else if (!inputs.length) { fire = true; why('No signal connected: acts as soon as its time allows'); }
    else if (c.mode === 'once') { fire = cond; why(cond ? 'Its signals are true' : notTrue()); }
    else if (inputs.some((r) => r.calls?.length)) { fire = cond; why(cond ? 'A new trade call arrived' : notTrue()); } // each new trade call is its own instruction: no cooldown
    else {
      const cool = (c.cooldownMinutes ?? 60) * 60000;
      const fresh = anyEvent || !st.lastCond;
      const rested = !st.lastFired || now - st.lastFired >= cool;
      fire = cond && fresh && rested;
      why(!cond ? notTrue() : !fresh ? 'Still true since it last acted: waits for its signals to become true again' : !rested ? `Cooling down: acts again after ${new Date(st.lastFired + cool).toLocaleString('en-GB')}` : 'Its signals became true');
    }
    st.lastCond = cond;
    if (fire) {
      st.fires = (st.fires || 0) + 1; st.lastFired = now;
      st.status = c.mode === 'once' || (!inputs.length && c.mode !== 'schedule') || (c.maxFires && st.fires >= c.maxFires) ? 'done' : 'waiting';
    } else st.status = 'waiting';
    return fire;
  }

  // ----------------------------------------------------------- actions
  async runAction(board, a, { trigger, evidence, call } = {}) {
    const c = a.config;
    const st = (a.state ||= {});
    st.lastRun = this.now();
    try {
      if (c.kind === 'notify' && this.dryRun) { st.result = 'Would send a notification'; this.log(board, 'notify', a.title, 'Notification (not sent in a backtest)', { nodeId: a.id }); return { id: a.id, ok: true }; }
      if (c.kind === 'notify') {
        if (!/^https?:\/\//.test(c.url || '')) throw new Error('Notification URL missing');
        const text = `${board.name}: ${c.message || a.title}${evidence?.text ? `\n“${evidence.text.slice(0, 200)}”` : ''}`;
        const r = await this.blockFetch()(c.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text, board: board.name, action: a.title, trigger: trigger?.title, evidence }), signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error('Notification URL answered ' + r.status);
        st.result = 'Sent'; this.log(board, 'notify', a.title, 'Notification sent', { nodeId: a.id });
        return { id: a.id, ok: true };
      }
      if (c.kind === 'follow') return await this.followCall(board, a, call, evidence);
      if (c.kind === 'close_all') return await this.closeAll(board, a);
      if (c.kind === 'option') return await this.openOptionAction(board, a);
      const accountId = c.accountId || board.accountId || 'paper';
      const acct = this.account(accountId);
      const broker = this.broker(accountId);
      const asset = resolveAsset(c.asset, c.market);
      const live = broker.live;
      if (live && !this.settings.liveTrading) throw new Blocked(`Live trading is off (Settings → Safety). Nothing was sent to ${acct.name}.`);
      if (c.kind === 'close') {
        const open = this.db.positions.filter((p) => p.status === 'open' && p.boardId === board.id && p.asset.symbol === asset.symbol && (c.side === 'any' || p.side === c.side));
        // a real account: the board only closes what it opened itself, never a position you opened elsewhere
        if (!open.length && live) throw new Skipped(`This board has no open ${asset.symbol} position on ${acct.name}: nothing was closed (it never closes positions it did not open)`);
        if (!open.length) { const f = await broker.close({ asset, side: c.side === 'any' ? undefined : c.side }); this.log(board, 'close', a.title, `Closed ${f.qty} ${asset.symbol} at ${f.price ?? 'market'}`, { nodeId: a.id, fill: f }); return { id: a.id, ok: true, fill: f }; }
        for (const p of open) await this.closePosition(p, 'Close action', c.fraction / 100);
        return { id: a.id, ok: true };
      }
      if (c.side === 'sell') {
        const { price } = await this.market.price(asset);
        const held = this.db.positions.filter((p) => p.status === 'open' && p.kind !== 'option' && p.side === 'long' && p.accountId === accountId && p.asset.symbol === asset.symbol);
        const heldQty = held.reduce((q, p) => q + p.qty, 0);
        // "all" sells everything; a % sells that share of what this account holds; dollars sell that much
        const qty = c.amount.type === 'all' ? undefined : c.amount.type === 'pct' ? (heldQty * c.amount.value) / 100 : c.amount.value / price;
        // a share of nothing is nothing: 0 never becomes "sell everything"; on a real account the board sells only what it
        // bought (OWASP A10, ASI10)
        if (qty !== undefined && !(qty > 0)) throw new Skipped(`Nothing to sell: this board holds no ${asset.symbol} on ${acct.name}`);
        if (live && !held.length) throw new Skipped(`This board holds no ${asset.symbol} on ${acct.name}: nothing was sold (it never sells what you bought elsewhere)`);
        if (live && qty !== undefined && qty > heldQty * (1 + 1e-6)) throw new Skipped(`This board holds ${fmtQty(heldQty)} ${asset.symbol} on ${acct.name}: it does not sell more than that`);
        this.guardLive(live, qty ? qty * price : heldQty * price, 1);
        if (qty === undefined && held.length) { for (const p of held) await this.closePosition(p, 'Sell action', 1); st.result = `Sold all ${asset.symbol}`; return { id: a.id, ok: true }; }
        const f = await broker.close({ asset, side: 'long', qty });
        // keep the board's own records in step with what was sold
        let left = f.qty || 0;
        for (const p of held) { if (left <= 0) break; const q = Math.min(p.qty, left); left -= q; p.qty -= q; if (p.qty <= p.initialQty * 1e-6) { p.status = 'closed'; p.closedAt = this.now(); p.exitPrice = f.price || price; p.closeReason = 'Sold'; p.pnl = (p.realized || 0) + (p.exitPrice - p.entry) * q; } }
        st.result = `Sold ${fmtQty(f.qty)} ${asset.symbol}`;
        this.log(board, 'order', a.title, `${st.result} at ${f.price ?? price}`, { nodeId: a.id, fill: f, live });
        return { id: a.id, ok: true, fill: f };
      }
      const usd = await this.amountUsd(broker, c.amount);
      const side = c.side === 'short' ? 'short' : 'long';
      const spot = c.side === 'buy';
      const pos = await this.openPosition(board, a, { accountId, asset, side, spot, usd, leverage: spot ? 1 : c.leverage, stopLossPct: c.stopLossPct, takeProfitPct: c.takeProfitSteps?.length ? null : c.takeProfitPct, tpPctSteps: c.takeProfitSteps, trailingStopPct: c.trailingStopPct, source: evidence ? { post: evidence } : undefined });
      return { id: a.id, ok: true, position: pos.id };
    } catch (e) {
      st.result = e.message;
      this.log(board, e instanceof Blocked ? 'blocked' : e instanceof Skipped ? 'skipped' : 'error', a.title, e.message, { nodeId: a.id, call: call ? describeCall(call) : undefined, evidence: call ? evidence : undefined });
      return { id: a.id, ok: false, error: e.message, skipped: e instanceof Skipped };
    } finally { this.emit({ type: 'board', board }); }
  }

  async amountUsd(broker, amount) {
    let usd = amount.value;
    if (amount.type === 'pct') usd = ((await broker.balance()).free * amount.value) / 100;
    return Math.floor(usd * 100) / 100;
  }
  // a board that opens too many positions in an hour is stopped: a loop, a flood of webhooks or a steered AI
  // cannot keep trading (OWASP ASI08 cascading failures, ASI10 rogue agents); the person switches it on again
  circuitBreaker(board) {
    if (this.dryRun) return;
    const max = Number(this.settings.maxOrdersPerHour ?? 20);
    if (!(max > 0)) return;
    const since = this.now() - 3600000;
    const n = this.db.positions.filter((p) => p.boardId === board.id && (p.openedAt || 0) > since).length + (this.db.options || []).filter((p) => p.boardId === board.id && (p.openedAt || 0) > since).length;
    // all boards together: at most 5 times the per-board limit of real positions an hour (no board is switched Off)
    const liveAll = this.db.positions.filter((p) => p.live && (p.openedAt || 0) > since).length;
    if (liveAll >= max * 5) throw new Blocked(`Safety stop: ${liveAll} real positions opened in the last hour by all boards together (limit ${max * 5}, 5 × Settings → Safety)`);
    if (n < max) return;
    board.status = 'off';
    this.log(board, 'error', 'Safety stop', `${n} positions opened in the last hour (limit ${max}, Settings → Safety): the board was switched Off. Check it, then switch it On again.`);
    trace({ type: 'system', boardId: board.id, level: 'error', title: 'Safety stop: board switched Off', text: `${n} positions in an hour (limit ${max})`, data: { opened: n, limit: max } });
    this.emit({ type: 'board', board });
    throw new Blocked(`Safety stop: ${n} positions opened in the last hour (limit ${max}). The board was switched Off.`);
  }
  guardLive(live, usd, leverage) {
    if (!live) return;
    if (!this.settings.liveTrading) throw new Blocked('Live trading is off (Settings → Safety). Nothing was sent.');
    if (this.settings.maxOrderUsd && usd > this.settings.maxOrderUsd) throw new Blocked(`$${usd} is above the $${this.settings.maxOrderUsd} limit per order (Settings → Safety)`);
    if (this.settings.maxLeverage && leverage > this.settings.maxLeverage) throw new Blocked(`${leverage}× is above the ${this.settings.maxLeverage}× leverage limit (Settings → Safety)`);
    const lim = Number(this.settings.dailyLossLimitUsd);
    if (lim > 0 && this.lossToday() >= lim) throw new Blocked(`Daily loss limit of $${lim} reached: no new live trades today`);
  }

  // Opens a position and records it for the watch loop.
  // Stops/targets as absolute prices (stopLossPrice, tpPrices) or as % from entry (stopLossPct, takeProfitPct, tpPctSteps).
  async openPosition(board, a, o) {
    const acct = this.account(o.accountId);
    const broker = this.broker(o.accountId);
    const live = broker.live;
    this.circuitBreaker(board);
    this.guardLive(live, o.usd, o.leverage);
    if (!(o.usd > 0)) throw new Error('Amount must be above 0');
    const { price } = await this.market.price(o.asset);
    const dir = o.side === 'long' ? 1 : -1;
    const tpAbs = (o.tpPrices || []).filter((x) => x > 0);
    const slPx = o.stopLossPrice ?? (o.stopLossPct ? price * (1 - (dir * o.stopLossPct) / 100) : null);
    if (slPx != null && dir * (price - slPx) <= 0) throw new Skipped(`Price ${fmtPx(price)} is already past the stop ${fmtPx(slPx)}: not opening`);
    const singleTp = tpAbs.length === 1 ? tpAbs[0] : !tpAbs.length && o.takeProfitPct && !(o.tpPctSteps || []).length ? price * (1 + (dir * o.takeProfitPct) / 100) : null;
    const f = await broker.open({ asset: o.asset, side: o.side, spot: o.spot, usd: o.usd, leverage: o.spot ? 1 : o.leverage, stopLossPrice: slPx, takeProfitPrice: singleTp });
    const entry = f.price || price;
    // stop and targets given in % follow the real fill price; absolute ones stay where the post put them
    const stop = o.stopLossPrice ?? (o.stopLossPct ? entry * (1 - (dir * o.stopLossPct) / 100) : null);
    let tpSteps = [];
    if (tpAbs.length > 1) tpSteps = tpAbs.map((px, i) => ({ price: px, pct: +((dir * (px - entry) / entry) * 100).toFixed(2), sizePct: i === tpAbs.length - 1 ? 100 : Math.floor(100 / tpAbs.length), done: false }));
    else if ((o.tpPctSteps || []).length) tpSteps = o.tpPctSteps.map((s) => ({ price: entry * (1 + (dir * s.pct) / 100), pct: s.pct, sizePct: s.sizePct, done: false }));
    const pos = {
      id: uid('p_'), boardId: board.id, actionId: a.id, accountId: o.accountId, platform: acct.platform, live, asset: o.asset, side: o.side, qty: f.qty, initialQty: f.qty, entry, leverage: o.spot ? 1 : o.leverage, margin: o.usd,
      stopLossPrice: stop, takeProfitPrice: tpAbs.length === 1 ? tpAbs[0] : singleTp && o.takeProfitPct ? entry * (1 + (dir * o.takeProfitPct) / 100) : null,
      tpSteps, trailingStopPct: o.trailingStopPct || null, best: entry, native: f.nativeStops || false, orderId: f.orderId, status: 'open', openedAt: this.now(),
      source: o.source
    };
    this.db.positions.push(pos);
    a.state.result = `${o.side === 'long' ? (o.spot ? 'Bought' : 'Long') : 'Short'} ${fmtQty(f.qty)} ${o.asset.symbol} at ${fmtPx(entry)}`;
    const notes = [...(f.notes || []), ...(o.notes || [])];
    const levels = `${pos.stopLossPrice ? ` · stop ${fmtPx(pos.stopLossPrice)}` : ''}${pos.takeProfitPrice ? ` · target ${fmtPx(pos.takeProfitPrice)}` : ''}${tpSteps.length ? ` · targets ${tpSteps.map((x) => fmtPx(x.price)).join(' / ')}` : ''}`;
    this.log(board, 'order', a.title, `${live ? '' : '[paper] '}${a.state.result} · $${o.usd}${o.spot ? '' : ` at ${o.leverage}×`}${levels}${notes.length ? ` (${notes.join('; ')})` : ''}`, { nodeId: a.id, fill: f, live, positionId: pos.id, evidence: o.source?.post });
    return pos;
  }

  // ----------------------------------------------------------- following trade calls
  async followCall(board, a, call, evidence) {
    const c = a.config;
    if (!call) throw new Skipped('No trade call to follow');
    const accountId = c.accountId || board.accountId || 'paper';
    const asset = resolveAsset(call.asset, call.market);
    const label = describeCall(call);
    const mine = () => this.db.positions.filter((p) => p.status === 'open' && p.boardId === board.id && p.actionId === a.id && p.asset.symbol === asset.symbol);
    const source = { call: label, post: evidence || call.post };

    if (call.action === 'close') {
      if (!c.followCloses) throw new Skipped(`He closed ${asset.symbol}; this action does not follow closes`);
      this.cancelPending(board, a, asset.symbol, 'he closed the trade');
      const open = mine();
      if (!open.length) throw new Skipped(`He closed ${asset.symbol}, but nothing is open here`);
      for (const p of open) await this.closePosition(p, `He closed (${label})`, Math.min(100, call.closePct || 100) / 100);
      a.state.result = `Closed ${asset.symbol} after his post`;
      return { id: a.id, ok: true };
    }
    if (call.action === 'update') {
      if (!c.followUpdates) throw new Skipped('This action does not follow stop/target updates');
      const open = mine();
      if (!open.length) throw new Skipped(`He updated ${asset.symbol}, but nothing is open here`);
      for (const p of open) {
        const { price } = await this.market.price(asset);
        const lv = sanitizeLevels({ ...call, entry: null }, p.side, price);
        const changes = [];
        if (lv.stopLoss) { p.stopLossPrice = lv.stopLoss; changes.push(`stop → ${fmtPx(lv.stopLoss)}`); }
        else if (call.breakeven && (p.side === 'long' ? price > p.entry : price < p.entry)) { p.stopLossPrice = p.entry; changes.push(`stop → entry ${fmtPx(p.entry)}`); }
        else if (call.breakeven) lv.notes.push(`stop to entry not applied: the price ${fmtPx(price)} is not ${p.side === 'long' ? 'above' : 'below'} the entry ${fmtPx(p.entry)} here, so it would close at once. Stop kept at ${p.stopLossPrice ? fmtPx(p.stopLossPrice) : 'none'}`);
        if (lv.takeProfits.length) { p.tpSteps = lv.takeProfits.map((px, i, all) => ({ price: px, pct: +(((p.side === 'long' ? 1 : -1) * (px - p.entry) / p.entry) * 100).toFixed(2), sizePct: i === all.length - 1 ? 100 : Math.floor(100 / all.length), done: false })); p.takeProfitPrice = null; changes.push(`targets → ${lv.takeProfits.map(fmtPx).join(' / ')}`); }
        if (!changes.length) throw new Skipped(`${asset.symbol}: ${lv.notes.join('; ') || 'update ignored, no usable level'}`);
        if (p.native) { p.native = false; changes.push('watched by Tradeboard now (the exchange’s first stop order stays until it is hit or cancelled)'); }
        this.log(board, 'update', a.title, `${asset.symbol} ${p.side}: ${changes.join(', ')}`, { nodeId: a.id, positionId: p.id, evidence });
      }
      this.store.save();
      return { id: a.id, ok: true };
    }
    const side = call.action;
    if (!c.sides.includes(side)) throw new Skipped(`${label}: this action only follows ${c.sides.join(' and ')} calls`);
    const opposite = mine().filter((p) => p.side !== side);
    if (opposite.length) {
      if (c.onOpposite === 'ignore') throw new Skipped(`${label}: already ${opposite[0].side} ${asset.symbol}, opposite calls are ignored`);
      for (const p of opposite) await this.closePosition(p, `Opposite call (${label})`, 1);
      if (c.onOpposite === 'close') { a.state.result = `Closed ${asset.symbol} on his opposite call`; return { id: a.id, ok: true }; }
    }
    if (mine().some((p) => p.side === side)) throw new Skipped(`${label}: already ${side} ${asset.symbol} from an earlier call`);
    const allOpen = this.db.positions.filter((p) => p.status === 'open' && p.boardId === board.id && p.actionId === a.id);
    if (allOpen.length >= c.maxOpenPositions) throw new Skipped(`${label}: ${allOpen.length} positions already open (limit ${c.maxOpenPositions})`);
    const { price } = await this.market.price(asset);
    if (!entryReady(call, side, price, c.maxChasePct)) {
      if (!c.waitForEntry) throw new Skipped(`${label}: price ${fmtPx(price)} is not at his entry, and waiting is off`);
      this.cancelPending(board, a, asset.symbol, 'a newer call replaced it');
      const pend = { id: uid('w_'), boardId: board.id, actionId: a.id, call, side, asset, evidence, createdAt: this.now(), expiresAt: this.now() + c.entryWaitHours * 3600000, status: 'waiting' };
      (this.db.pending ||= []).push(pend);
      a.state.result = `Waiting for ${asset.symbol} ${entryWord(call, side)} (now ${fmtPx(price)})`;
      this.log(board, 'waiting', a.title, `${label} · waiting for the price ${entryWord(call, side)} (now ${fmtPx(price)}), up to ${c.entryWaitHours} h`, { nodeId: a.id, evidence });
      this.store.save();
      return { id: a.id, ok: true, pending: pend.id };
    }
    return this.executeCall(board, a, call, side, asset, evidence, price, accountId, source);
  }

  async executeCall(board, a, call, side, asset, evidence, price, accountId, source) {
    const c = a.config;
    const broker = this.broker(accountId);
    const spot = c.instrument === 'spot';
    let leverage = spot ? 1 : c.leverage;
    if (!spot && c.useCallLeverage && call.leverage > 0) leverage = Math.min(call.leverage, Math.max(c.leverage, this.settings.maxLeverage || c.leverage));
    const usd = await this.amountUsd(broker, c.amount);
    const lv = c.useCallLevels ? sanitizeLevels(call, side, price) : { stopLoss: null, takeProfits: [], notes: [] };
    // a stop that would cost more than the whole margin is useless with leverage: fall back to the default
    if (lv.stopLoss && leverage > 1 && Math.abs(price - lv.stopLoss) / price >= 1 / leverage) { lv.notes.push(`his stop is beyond liquidation at ${leverage}×, using −${c.stopLossPct ?? 5}%`); lv.stopLoss = null; }
    const o = { accountId, asset, side, spot, usd, leverage, trailingStopPct: null, source, notes: lv.notes };
    if (lv.stopLoss) o.stopLossPrice = lv.stopLoss; else o.stopLossPct = c.stopLossPct ?? (leverage > 1 ? 5 : null);
    if (lv.takeProfits.length) o.tpPrices = lv.takeProfits; else o.takeProfitPct = c.takeProfitPct;
    const pos = await this.openPosition(board, a, o);
    return { id: a.id, ok: true, position: pos.id };
  }

  cancelPending(board, a, symbol, why) {
    for (const w of (this.db.pending || []).filter((x) => x.status === 'waiting' && x.boardId === board.id && x.actionId === a.id && x.asset.symbol === symbol)) {
      w.status = 'cancelled'; w.reason = why;
      this.log(board, 'skipped', a.title, `Stopped waiting for ${describeCall(w.call)}: ${why}`, { nodeId: a.id });
    }
  }

  // entries that wait for his price
  async checkPending() {
    const list = (this.db.pending || []).filter((w) => w.status === 'waiting');
    for (const w of list) {
      const board = this.db.boards.find((b) => b.id === w.boardId);
      const a = board?.nodes.find((n) => n.id === w.actionId);
      if (!board || !a || board.status !== 'on') { if (!board || !a) w.status = 'cancelled'; continue; }
      if (this.now() > w.expiresAt) { w.status = 'expired'; this.log(board, 'skipped', a.title, `${describeCall(w.call)}: the price never reached his entry, gave up after ${a.config.entryWaitHours} h`, { nodeId: a.id }); continue; }
      let price;
      try { price = (await this.market.price(w.asset)).price; } catch { continue; }
      if (!entryReady(w.call, w.side, price, a.config.maxChasePct)) continue;
      w.status = 'done';
      await withTrace({ boardId: board.id, nodeId: a.id }, async () => {
        trace({ type: 'decision', level: 'info', title: `Entry reached: ${a.title}`, text: `${describeCall(w.call)} · price now ${fmtPx(price)}`, data: { waitId: w.id, call: w.call, price } });
        try { await this.executeCall(board, a, w.call, w.side, w.asset, w.evidence, price, a.config.accountId || board.accountId || 'paper', { call: describeCall(w.call), post: w.evidence }); }
        catch (e) { a.state.result = e.message; this.log(board, e instanceof Blocked ? 'blocked' : e instanceof Skipped ? 'skipped' : 'error', a.title, e.message, { nodeId: a.id }); }
      });
      this.emit({ type: 'board', board });
    }
    if ((this.db.pending || []).length > 500) this.db.pending = this.db.pending.filter((w) => w.status === 'waiting' || this.now() - w.createdAt < 7 * 864e5);
  }

  // ----------------------------------------------------------- options
  async openOptionAction(board, a) {
    const c = a.config;
    if (!this.catalog) throw new Error('option data unavailable');
    const accountId = c.accountId || board.accountId || 'paper';
    const acct = this.account(accountId);
    const broker = this.broker(accountId);
    if (!broker.openOption) throw new BrokerError(`${acct.name} does not trade options`);
    const underlying = resolveAsset(c.asset, c.market);
    const contract = await this.catalog.pickOption(underlying, { right: c.right, expiryDays: c.expiryDays, expiry: c.expiry, strikeMode: c.strikeMode, strikeValue: c.strikeValue });
    const price = contract.ask > 0 ? contract.ask : contract.mark || contract.last;
    if (!(price > 0)) throw new Skipped(`${contract.id} has no ask price right now (market closed?)`);
    const per = price * contract.multiplier;
    const step = contract.multiplier === 100 ? 1 : 0.1;
    let qty = c.amount.type === 'contracts' ? c.amount.value : Math.floor((c.amount.value / per) / step) * step;
    qty = Math.round(qty * 10) / 10;
    if (!(qty > 0)) throw new Skipped(`$${c.amount.value} is less than one contract of ${contract.id} ($${per.toFixed(2)})`);
    this.circuitBreaker(board);   // options count like any other position (OWASP ASI08)
    this.guardLive(broker.live, qty * per, 1);
    const f = await broker.openOption({ underlying, contract, qty });
    const entry = f.price || price;
    const pos = {
      id: uid('p_'), kind: 'option', boardId: board.id, actionId: a.id, accountId, platform: acct.platform, live: broker.live, asset: underlying, side: 'long', right: contract.right,
      contract: { id: contract.id, expiry: contract.expiry, strike: contract.strike, right: contract.right, multiplier: contract.multiplier }, venue: { symbol: f.venueSymbol, conid: f.venueConid },
      qty: f.qty || qty, initialQty: f.qty || qty, entry, margin: round2(entry * (f.qty || qty) * contract.multiplier), leverage: 1, best: entry,
      stopLossPrice: c.stopLossPct ? entry * (1 - c.stopLossPct / 100) : null, takeProfitPrice: c.takeProfitPct ? entry * (1 + c.takeProfitPct / 100) : null, tpSteps: [],
      closeDaysBeforeExpiry: c.closeDaysBeforeExpiry ?? 1, status: 'open', openedAt: this.now(), orderId: f.orderId
    };
    this.db.positions.push(pos);
    a.state.result = `Bought ${pos.qty} × ${optionLabel(pos)} at ${fmtPx(entry)}`;
    this.log(board, 'order', a.title, `${broker.live ? '' : '[paper] '}${a.state.result} · $${pos.margin} premium${pos.stopLossPrice ? ` · stop ${fmtPx(pos.stopLossPrice)}` : ''}${pos.takeProfitPrice ? ` · target ${fmtPx(pos.takeProfitPrice)}` : ''} · ${underlying.symbol} at ${fmtPx(contract.underlyingPrice)} (${contract.source})`, { nodeId: a.id, live: broker.live, positionId: pos.id });
    this.store.save();
    return { id: a.id, ok: true, position: pos.id };
  }

  async monitorOption(p) {
    const now = this.now();
    const expiryAt = Date.parse(p.contract.expiry + 'T21:00:00Z');
    const q = await this.catalog?.optionQuote(p.asset, p.contract.id).catch(() => null);
    if (!q && now > expiryAt) {
      // expired: settles at intrinsic value
      const u = await this.market.price(p.asset).then((x) => x.price).catch(() => null);
      if (u == null) return;
      const intrinsic = Math.max(0, p.contract.right === 'call' ? u - p.contract.strike : p.contract.strike - u);
      return this.closePosition(p, intrinsic > 0 ? 'Expired in the money' : 'Expired worthless', 1, intrinsic);
    }
    if (!q) return;
    p.mark = q.mid; p.underlyingPrice = q.underlyingPrice;
    p.unrealized = (q.mid - p.entry) * p.qty * p.contract.multiplier;
    if (q.mid > p.best) p.best = q.mid;
    if (p.stopLossPrice && q.mid <= p.stopLossPrice) return this.closePosition(p, 'Stop loss (premium)', 1);
    if (p.takeProfitPrice && q.mid >= p.takeProfitPrice) return this.closePosition(p, 'Take profit (premium)', 1);
    if (p.closeDaysBeforeExpiry > 0 && expiryAt - now <= p.closeDaysBeforeExpiry * 864e5) return this.closePosition(p, `Closed ${p.closeDaysBeforeExpiry} day(s) before expiry`, 1);
  }

  // ----------------------------------------------------------- close all
  async closeAll(board, a) {
    const c = a.config;
    const accountId = c.accountId || board.accountId || 'paper';
    const broker = this.broker(accountId);
    if (broker.live && !this.settings.liveTrading) throw new Blocked('Live trading is off (Settings → Safety). Nothing was closed.');
    const pick = (p) => p.status === 'open' && (c.scope === 'account' ? p.accountId === accountId : p.boardId === board.id) && (c.filter === 'all' || (c.filter === 'options' ? p.kind === 'option' : p.kind !== 'option' && p.side === c.filter));
    const list = this.db.positions.filter(pick);
    for (const p of list) await this.closePosition(p, 'Close all', 1);
    let extra = [];
    if (c.scope === 'account' && c.filter === 'all' && broker.closeAll) {
      extra = await broker.closeAll().catch((e) => [{ error: e.message }]);
      for (const p of this.db.positions.filter((x) => x.status === 'open' && x.accountId === accountId)) { p.status = 'closed'; p.closedAt = this.now(); p.closeReason = 'Close all (account)'; }
    }
    for (const w of (this.db.pending || []).filter((x) => x.status === 'waiting' && x.boardId === board.id)) { w.status = 'cancelled'; w.reason = 'close all'; }
    const n = list.length + extra.filter((x) => !x.error).length;
    a.state.result = n ? `Closed ${n} position${n > 1 ? 's' : ''}` : 'Nothing was open';
    this.log(board, 'close', a.title, `${a.state.result}${c.scope === 'account' ? ' on the whole account' : ' opened by this board'}${extra.some((x) => x.error) ? ` (some failed: ${extra.filter((x) => x.error).map((x) => x.error).join('; ')})` : ''}`, { nodeId: a.id });
    this.store.save();
    return { id: a.id, ok: true, closed: n };
  }

  lossToday() {
    const start = new Date(this.now()); start.setHours(0, 0, 0, 0);
    const pnl = this.db.positions.filter((p) => p.live && p.closedAt >= start.getTime()).reduce((s, p) => s + (p.pnl || 0), 0);
    return Math.max(0, -pnl);
  }

  // ----------------------------------------------------------- position watch
  async monitor() {
    await this.checkPending();
    const open = this.db.positions.filter((p) => p.status === 'open');
    for (const p of open) {
      await withTrace({ boardId: p.boardId, nodeId: p.actionId, run: undefined }, () => this.#watch(p));
    }
    await this.#syncNative();
  }
  async #watch(p) {
    {
      if (p.kind === 'option') { await this.monitorOption(p).catch(() => {}); return this.#mark(p); }
      let price;
      try { price = (await this.market.price(p.asset)).price; } catch { return; }
      p.mark = price;
      const dir = p.side === 'long' ? 1 : -1;
      // a backtest gives the whole candle: stops and targets are checked on its high and low,
      // and filled at their level (or at the open when the price gapped through them)
      const bar = this.market.bar ? this.market.bar(p.asset, p.openedAt) : null;
      const lo = bar ? Math.min(bar.l, price) : price, hi = bar ? Math.max(bar.h, price) : price;
      const worst = dir > 0 ? lo : hi, top = dir > 0 ? hi : lo;
      const stopFill = (lvl) => (bar ? (dir * (bar.o - lvl) <= 0 ? bar.o : lvl) : undefined);
      const tpFill = (lvl) => (bar ? (dir * (bar.o - lvl) >= 0 ? bar.o : lvl) : undefined);
      if (!bar) {
        if (dir * (price - p.best) > 0) p.best = price;
        if (p.trailingStopPct) { const trail = p.best * (1 - (dir * p.trailingStopPct) / 100); if (!p.stopLossPrice || dir * (trail - p.stopLossPrice) > 0) p.stopLossPrice = trail; }
      }
      p.unrealized = dir * (price - p.entry) * p.qty;
      if (p.platform === 'paper' && p.leverage > 1) {
        const liq = p.entry - (dir * p.margin) / p.initialQty;
        if (dir * (worst - liq) <= 0) { await this.closePosition(p, 'Liquidated', 1, stopFill(liq)); return; }
      }
      const watchSl = p.native !== true && p.native !== 'sl';
      if (watchSl && p.stopLossPrice && dir * (worst - p.stopLossPrice) <= 0) { await this.closePosition(p, 'Stop loss', 1, stopFill(p.stopLossPrice)); return; }
      if (p.native !== true && p.takeProfitPrice && dir * (top - p.takeProfitPrice) >= 0) { await this.closePosition(p, 'Take profit', 1, tpFill(p.takeProfitPrice)); return; }
      for (const s of p.tpSteps || []) {
        if (s.done || dir * (top - s.price) < 0) continue;
        s.done = true;
        const last = p.tpSteps.every((x) => x.done);
        await this.closePosition(p, `Take profit +${s.pct}%`, last ? 1 : Math.min(1, (p.initialQty * s.sizePct) / 100 / p.qty), tpFill(s.price));
        if (p.status !== 'open') break;
      }
      if (bar && p.status === 'open') {
        if (dir * (top - p.best) > 0) p.best = top;
        if (p.trailingStopPct) { const trail = p.best * (1 - (dir * p.trailingStopPct) / 100); if (!p.stopLossPrice || dir * (trail - p.stopLossPrice) > 0) p.stopLossPrice = trail; }
      }
    }
    this.#mark(p);
  }
  async #syncNative() {
    // positions closed on the exchange itself (native stops) are synced every 5 minutes
    if (this.now() - this.lastSync > 300000) {
      this.lastSync = this.now();
      const byAcct = new Map();
      for (const p of this.db.positions.filter((x) => x.status === 'open' && x.platform !== 'paper' && x.native)) (byAcct.get(p.accountId) || byAcct.set(p.accountId, []).get(p.accountId)).push(p);
      for (const [acc, ps] of byAcct) {
        try {
          const live = await this.broker(acc).positions();
          for (const p of ps) if (!live.some((l) => String(l.symbol).startsWith(p.asset.symbol) && l.side === p.side)) { p.status = 'closed'; p.closedAt = this.now(); p.closeReason = 'Closed on the exchange (stop or take profit)'; }
        } catch {}
      }
    }
  }

  // the price of an open position at most once a minute, for the audit trail
  #mark(p) {
    if (p.status !== 'open') return;
    this.marks ||= new Map();
    const last = this.marks.get(p.id) || 0;
    if (this.now() - last < 60000) return;
    this.marks.set(p.id, this.now());
    const dir = p.side === 'long' ? 1 : -1;
    const px = p.mark;
    trace({ type: 'position', level: 'debug', title: `${p.kind === 'option' ? optionLabel(p) : `${p.side === 'long' ? 'Long' : 'Short'} ${p.asset.symbol}`}: ${px == null ? 'no price' : fmtPx(px)}`, text: `${p.unrealized == null ? '' : `${p.unrealized >= 0 ? '+' : '−'}$${Math.abs(p.unrealized).toFixed(2)} unrealized`}${p.stopLossPrice && px ? ` · stop ${fmtPx(p.stopLossPrice)} (${((dir * (px - p.stopLossPrice) / px) * 100).toFixed(2)}% away)` : ''}${p.takeProfitPrice && px ? ` · target ${fmtPx(p.takeProfitPrice)}` : ''}`, data: { positionId: p.id, asset: p.asset.symbol, side: p.side, qty: p.qty, entry: p.entry, mark: px, unrealized: p.unrealized, stop: p.stopLossPrice, target: p.takeProfitPrice, steps: p.tpSteps?.filter((x) => !x.done).map((x) => x.price), leverage: p.leverage, platform: p.platform } });
  }

  async closePosition(p, reason, fraction = 1, settlePrice) {
    const board = this.db.boards.find((b) => b.id === p.boardId);
    if (p.kind === 'option') {
      try {
        const qty = fraction >= 0.999 ? p.qty : Math.round(p.qty * fraction * 10) / 10;
        const f = await this.broker(p.accountId).closeOption({ contract: p.contract, qty, price: settlePrice, venueSymbol: p.venue?.symbol, venueConid: p.venue?.conid });
        const exit = f.price ?? settlePrice ?? p.mark ?? 0;
        const pnl = f.pnl ?? (exit - p.entry) * qty * p.contract.multiplier;
        p.qty -= qty; p.realized = (p.realized || 0) + pnl;
        if (p.qty <= 1e-9) { p.status = 'closed'; p.closedAt = this.now(); p.exitPrice = exit; p.pnl = p.realized; p.closeReason = reason; }
        if (board) this.log(board, 'close', reason, `${p.platform === 'paper' ? '[paper] ' : ''}Sold ${qty} × ${optionLabel(p)} at ${fmtPx(exit)} · ${pnl >= 0 ? '+' : '−'}$${Math.abs(pnl).toFixed(2)}`, { positionId: p.id, nodeId: p.actionId, pnl });
      } catch (e) {
        if (/No open/.test(e.message)) { p.status = 'closed'; p.closedAt = this.now(); p.closeReason = 'Already closed'; }
        if (board && p.lastError !== e.message) { p.lastError = e.message; this.log(board, 'error', reason, e.message, { positionId: p.id }); }
      }
      this.store.save();
      return;
    }
    try {
      const qty = fraction >= 0.999 ? p.qty : p.qty * fraction;
      const f = await this.broker(p.accountId).close({ asset: p.asset, side: p.side, qty, price: settlePrice });
      const exit = f.price || p.mark;
      const pnl = f.pnl ?? (p.side === 'long' ? 1 : -1) * (exit - p.entry) * f.qty;
      p.qty -= f.qty || qty;
      p.realized = (p.realized || 0) + (pnl || 0);
      if (fraction >= 0.999 || p.qty <= p.initialQty * 1e-6) { p.status = 'closed'; p.closedAt = this.now(); p.exitPrice = exit; p.pnl = p.realized; p.closeReason = reason; }
      if (board) this.log(board, 'close', reason, `${p.platform === 'paper' ? '[paper] ' : ''}Closed ${fmtQty(f.qty || qty)} ${p.asset.symbol} ${p.side} at ${fmtPx(exit)} · ${pnl >= 0 ? '+' : '−'}$${Math.abs(pnl || 0).toFixed(2)}`, { positionId: p.id, nodeId: p.actionId, pnl });
    } catch (e) {
      if (/No open/.test(e.message)) { p.status = 'closed'; p.closedAt = this.now(); p.closeReason = 'Position already closed'; }
      if (board && p.lastError !== e.message) { p.lastError = e.message; this.log(board, 'error', reason, e.message, { positionId: p.id }); }
    }
    this.store.save();
  }

  log(board, type, title, text, data = {}) {
    const play = { id: uid('l_'), boardId: board.id, at: this.now(), type, title, text, ...data };
    this.db.plays.push(play);
    if (!['trigger', 'signal'].includes(type)) trace({ type: 'decision', boardId: board.id, nodeId: data.nodeId, level: PLAY_LEVEL[type] || 'event', title: `${PLAY_WORD[type] || type}: ${title}`, text, data: { play: type, positionId: data.positionId, call: data.call, fill: data.fill, live: data.live, pnl: data.pnl, post: data.evidence ? { text: data.evidence.text, url: data.evidence.url, at: data.evidence.at } : undefined } });
    this.store.save();
    this.emit({ type: 'play', play });
    return play;
  }
}

class Blocked extends Error {}
class Skipped extends Error {}

// Is the price where his call says to enter?
export function entryReady(call, side, price, chasePct = 2) {
  const e = call.entry;
  if (!e) return true;
  if (call.condition === 'above') return price >= e;
  if (call.condition === 'below') return price <= e;
  // an entry zone: do not chase more than chasePct past his price
  return side === 'long' ? price <= e * (1 + chasePct / 100) : price >= e * (1 - chasePct / 100);
}
const entryWord = (call, side) => (call.condition === 'above' ? `to go above ${fmtPx(call.entry)}` : call.condition === 'below' ? `to go below ${fmtPx(call.entry)}` : side === 'long' ? `to come back near ${fmtPx(call.entry)}` : `to come back near ${fmtPx(call.entry)}`);
const fmtPx = (n) => (n >= 1000 ? '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n >= 1 ? '$' + n.toFixed(2) : '$' + n.toPrecision(4));
const round2 = (n) => Math.round(n * 100) / 100;
export const optionLabel = (p) => `${p.asset.symbol} ${p.contract.strike} ${p.contract.right} ${new Date(p.contract.expiry + 'T12:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit', timeZone: 'UTC' })}`;
const fmtQty = (n) => (n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toPrecision(4));

// Is a schedule slot due since the last one?
export function scheduleDue(raw = {}, last, now) {
  const s = normalizeSchedule(raw);
  if (s.freq === 'minutes') return !last || now - last >= s.every * 60000 - 1000;
  const slot = lastSlot(s, now);
  const grace = s.freq === 'hourly' ? 30 * 60000 : 6 * 3600000;
  return slot != null && slot > (last || 0) && now - slot < grace;
}
// the most recent scheduled moment at or before now (local time)
export function lastSlot(s, now) {
  const d = new Date(now);
  if (s.freq === 'hourly') { d.setMinutes(s.minute || 0, 0, 0); if (d.getTime() > now) d.setHours(d.getHours() - 1); return d.getTime(); }
  const [h, m] = String(s.time || '09:00').split(':').map(Number);
  d.setHours(h, m, 0, 0);
  if (d.getTime() > now) d.setDate(d.getDate() - 1);
  for (let i = 0; i < 62; i++) {
    const day = d.getDay();
    const dim = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    const ok = s.freq === 'daily' ? !s.days || s.days.includes(day) : s.freq === 'weekdays' ? day >= 1 && day <= 5 : s.freq === 'weekly' ? day === s.weekday : s.freq === 'monthly' ? d.getDate() === Math.min(s.monthday, dim) : false;
    if (ok) return d.getTime();
    d.setDate(d.getDate() - 1);
  }
  return null;
}
export function nextSlot(raw, now) {
  const s = normalizeSchedule(raw);
  if (s.freq === 'minutes') return now + s.every * 60000;
  for (let t = now + 60000; t < now + 63 * 864e5; t += s.freq === 'hourly' ? 60000 : 3600000) {
    const ls = lastSlot(s, t);
    if (ls > now) return ls;
  }
  return null;
}

// ------------------------------------------------------------------ audit helpers
const PLAY_LEVEL = { error: 'error', blocked: 'warn', skipped: 'info', waiting: 'info', board: 'info', notify: 'event' };
const PLAY_WORD = { call: 'Trade call', signal: 'Signal', trigger: 'Trigger', order: 'Order', close: 'Closed', update: 'Updated', waiting: 'Waiting', skipped: 'Not followed', blocked: 'Blocked', error: 'Error', notify: 'Notification', board: 'Board' };
const aiPost = (item) => ({ id: item.id, author: item.author, at: item.at, url: item.url, text: String(item.text || '').slice(0, 2000), context: item.context ? String(item.context).slice(0, 600) : undefined });

// a signal that starts failing, keeps failing, or works again
function traceHealth(s, r, prevErr, now) {
  const st = s.state;
  if (r.error) {
    if (!prevErr) { st.failingSince = now; st.failCount = 0; }
    st.failCount = (st.failCount || 0) + 1;
    return;
  }
  if (prevErr && st.failingSince) {
    const mins = Math.max(1, Math.round((now - st.failingSince) / 60000));
    trace({ type: 'check', level: 'event', title: `${s.title}: working again`, text: `after ${st.failCount || 1} failed check${st.failCount > 1 ? 's' : ''} over ${mins} min (since ${new Date(st.failingSince).toLocaleTimeString('en-GB')}): ${prevErr}`, data: { failedChecks: st.failCount, since: st.failingSince, lastError: prevErr } });
  }
  st.failingSince = null; st.failCount = 0;
}

function traceCheck(s, r, was, ms) {
  const c = s.config;
  const checked = r.checked || [];
  const matched = r.event && r.value;
  const fails = s.state?.failCount || 0;
  const repeat = r.error && fails > 1;
  const netErr = r.error && /timed out|connection|network|DNS|host not found|unreachable|reset|refused|no answer|fetch failed/i.test(r.error);
  const level = r.error ? (netErr ? (fails === 3 ? 'error' : fails === 1 ? 'warn' : 'info') : repeat ? 'info' : 'error') : matched ? 'event' : checked.length || (was !== undefined && was !== r.value) ? 'info' : 'debug';
  const fetched = s.state?.lastFetched;
  const head = r.error ? (netErr && fails === 1 ? 'network hiccup, will retry at the next check' : netErr && fails === 3 ? `network down: ${fails} checks in a row failed` : repeat ? `still failing (${fails} checks in a row)` : 'could not be checked') : matched ? (r.calls?.length ? `${r.calls.length} trade call${r.calls.length > 1 ? 's' : ''}` : 'yes') : r.value ? 'true' : checked.length ? `${checked.length} new item${checked.length > 1 ? 's' : ''}, no match` : 'nothing new';
  trace({
    type: 'check', level, title: `${s.title}: ${head}`, text: r.error || r.detail, ms,
    data: {
      kind: c.kind, value: !!r.value, new: !!r.event, detail: r.detail, error: r.error, fetched,
      items: checked.length ? checked.map((x) => ({ text: String(x.item.text || '').slice(0, 700), url: x.item.url, at: x.item.at, author: x.item.author, match: x.match, reason: x.reason, calls: x.calls?.length ? x.calls.map(describeCall) : undefined })) : undefined,
      latest: !checked.length && s.state?.latest ? { text: String(s.state.latest.text || '').slice(0, 280), at: s.state.latest.at, url: s.state.latest.url } : undefined
    }
  });
}

// outgoing HTTP from signals and notifications (AI calls are recorded on their own)
export function tracedFetch(f) {
  return async (url, opts = {}) => {
    const t0 = Date.now();
    const method = (opts.method || 'GET').toUpperCase();
    const u = redactUrl(String(url));
    const host = (() => { try { return new URL(String(url)).host; } catch { return ''; } })();
    try {
      const r = await f(url, opts);
      if (traceContext().source === 'backtest') return r;
      const len = Number(r.headers?.get?.('content-length')) || undefined;
      const extra = {};
      for (const h of ['x-rate-limit-remaining', 'x-rate-limit-reset', 'retry-after']) { const v = r.headers?.get?.(h); if (v) extra[h] = v; }
      trace({ type: 'request', level: r.ok ? 'debug' : 'info', title: `${method} ${host} → ${r.status}`, text: r.ok ? '' : u, ms: Date.now() - t0, data: { method, url: u, status: r.status, bytes: len, ...extra } });
      return r;
    } catch (e) {
      trace({ type: 'request', level: 'info', title: `${method} ${host} failed`, text: `${u} · ${e.message}`, ms: Date.now() - t0, data: { method, url: u, error: e.message } });
      throw e;
    }
  };
}

// every order a broker is asked to place (and balance/position reads, as details)
const BROKER_CALLS = { open: 'info', close: 'info', openOption: 'info', closeOption: 'info', closeAll: 'info', balance: 'debug', positions: 'debug' };
export function tracedBroker(b, acct) {
  const label = `${acct.name || acct.platform}${b.live ? '' : ' (paper)'}`;
  return new Proxy(b, {
    get(target, prop) {
      const v = target[prop];
      if (typeof v !== 'function') return v;
      if (!BROKER_CALLS[prop]) return v.bind(target);
      return async (...args) => {
        const t0 = Date.now();
        const a = args[0] && typeof args[0] === 'object' ? { ...args[0], asset: args[0].asset?.symbol, underlying: args[0].underlying?.symbol, contract: args[0].contract?.id || args[0].contract?.strike } : args[0];
        try {
          const r = await v.apply(target, args);
          const out = prop === 'positions' ? { count: r?.length } : prop === 'balance' ? r : r && typeof r === 'object' ? { orderId: r.orderId, qty: r.qty, price: r.price, fee: r.fee, pnl: r.pnl, nativeStops: r.nativeStops, notes: r.notes } : r;
          trace({ type: 'broker', level: BROKER_CALLS[prop], title: `${label}: ${prop}${a?.asset ? ' ' + a.asset : ''}${a?.side ? ' ' + a.side : ''} → ok`, text: brokerText(prop, a, r), ms: Date.now() - t0, data: { account: acct.id, platform: acct.platform, live: !!b.live, call: prop, request: a, response: out } });
          return r;
        } catch (e) {
          trace({ type: 'broker', level: 'error', title: `${label}: ${prop}${a?.asset ? ' ' + a.asset : ''} → refused`, text: e.message, ms: Date.now() - t0, data: { account: acct.id, platform: acct.platform, live: !!b.live, call: prop, request: a, error: e.message } });
          throw e;
        }
      };
    }
  });
}
function brokerText(prop, a, r) {
  if (prop === 'open') return `${a.spot ? 'buy' : a.side} ${a.asset} $${a.usd}${a.leverage > 1 ? ` at ${a.leverage}×` : ''}${a.stopLossPrice ? ` · stop ${fmtPx(a.stopLossPrice)}` : ''}${a.takeProfitPrice ? ` · target ${fmtPx(a.takeProfitPrice)}` : ''} → filled ${r?.qty ?? '?'} at ${r?.price != null ? fmtPx(r.price) : 'market'}`;
  if (prop === 'close') return `close ${a.qty ?? 'all'} ${a.asset} ${a.side || ''} → ${r?.qty ?? '?'} at ${r?.price != null ? fmtPx(r.price) : 'market'}`;
  if (prop === 'balance') return r ? `${r.currency} ${r.total} total, ${r.free} free` : '';
  if (prop === 'positions') return `${r?.length ?? 0} open`;
  return '';
}
