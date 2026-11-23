// The engine: every tick, for each board that is ON, check its signals, fire triggers,
// run actions, then watch open positions (stop loss, take profit steps, trailing stop,
// paper liquidation).
import crypto from 'node:crypto';
import { evaluateSignal, SIGNAL_KINDS, JUDGE_SYSTEM, judgePrompt } from './signals/index.js';
import { makeBroker, BrokerError } from './brokers/index.js';
import { resolveAsset } from './market/index.js';
import { complete, parseJson } from './ai/index.js';
import { uid } from './store.js';

export const PAPER_ACCOUNT = { id: 'paper', name: 'Paper trading', platform: 'paper', config: { startBalance: 10000 } };
const HOLD_MS = 60 * 60 * 1000; // a matching post counts as "true" for an hour when combined with other signals

export class Engine {
  constructor({ store, box, market, emit = () => {}, fetchImpl = fetch, now = () => Date.now() }) {
    this.store = store; this.box = box; this.market = market; this.emit = emit; this.fetch = fetchImpl; this.now = now;
    this.brokers = new Map(); this.verdicts = new Map(); this.busy = new Set(); this.timer = null; this.lastSync = 0;
  }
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
  stop() { clearTimeout(this.timer); this.timer = null; }

  async tick() {
    for (const b of this.db.boards.filter((x) => x.status === 'on')) await this.runBoard(b).catch((e) => this.log(b, 'error', 'Board error', e.message));
    await this.monitor();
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
      this.brokers.set(key, makeBroker(full, { db: this.db, market: this.market, save: () => this.store.save(), fetchImpl: this.fetch }));
    }
    return this.brokers.get(key);
  }
  forgetBroker(id) { for (const k of this.brokers.keys()) if (k.startsWith(id + ':')) this.brokers.delete(k); }

  async judge(statement, item) {
    const key = crypto.createHash('sha1').update(statement + '\u0000' + item.id + item.text).digest('hex');
    if (this.verdicts.has(key)) return this.verdicts.get(key);
    const p = this.provider(this.settings.judgeProviderId);
    if (!p) throw new Error('Reading posts needs an AI provider (Settings → AI providers)');
    const r = await complete(p, { system: JUDGE_SYSTEM, messages: [{ role: 'user', content: judgePrompt(statement, item) }], json: true, maxTokens: 200 }, this.fetch);
    const j = parseJson(r.text);
    const v = { match: j.match === true || j.match === 'true', reason: String(j.reason || '').slice(0, 300) };
    this.verdicts.set(key, v);
    if (this.verdicts.size > 2000) this.verdicts.delete(this.verdicts.keys().next().value);
    return v;
  }
  signalCtx() {
    const sec = this.box.open(this.settings.secrets?.x) || {};
    return { market: this.market, fetch: this.fetch, judge: (s, i) => this.judge(s, i), xBearerToken: sec.bearerToken, xRssTemplate: this.settings.xRssTemplate, now: this.now() };
  }

  // ----------------------------------------------------------- one board
  async runBoard(board, { test = false } = {}) {
    if (this.busy.has(board.id) && !test) return null;
    this.busy.add(board.id);
    const now = this.now();
    const report = { at: now, signals: [], triggers: [], actions: [] };
    try {
      const nodes = test ? structuredClone(board.nodes) : board.nodes;
      const ctx = this.signalCtx();
      const results = new Map();
      for (const s of nodes.filter((n) => n.type === 'signal')) {
        let r;
        try { r = await evaluateSignal(s, ctx, { test }); s.state.error = null; }
        catch (e) { r = { value: false, event: false, error: e.message, detail: e.message }; s.state.error = e.message; }
        if (!r.skipped) { s.state.detail = r.detail; s.state.value = r.value; s.state.lastCheck = now; }
        const ev = SIGNAL_KINDS[s.config.kind]?.event;
        const held = ev && s.state.lastMatch && now - s.state.lastMatch.matchedAt < HOLD_MS;
        results.set(s.id, { ...r, value: r.value || !!held, isEvent: ev });
        report.signals.push({ id: s.id, title: s.title, value: r.value, detail: r.detail, error: r.error, evidence: r.evidence, checked: test && r.checked ? r.checked.map((c) => ({ text: c.item.text.slice(0, 200), url: c.item.url, at: c.item.at, match: c.match, reason: c.reason })) : undefined, latest: s.state.latest });
        if (!test && r.event && r.value) this.log(board, 'signal', s.title, r.detail, { nodeId: s.id, evidence: r.evidence });
        if (!test && r.error && s.state.lastLoggedError !== r.error) { s.state.lastLoggedError = r.error; this.log(board, 'error', s.title, r.error, { nodeId: s.id }); }
      }
      for (const t of nodes.filter((n) => n.type === 'trigger')) {
        const inputs = board.edges.filter((e) => e.to === t.id).map((e) => results.get(e.from)).filter(Boolean);
        const fire = this.evalTrigger(t, inputs, now, test);
        report.triggers.push({ id: t.id, title: t.title, fire, status: t.state.status });
        if (!fire) continue;
        const evidence = inputs.find((r) => r.evidence)?.evidence;
        if (test) { report.actions.push(...board.edges.filter((e) => e.from === t.id).map((e) => ({ id: e.to, wouldRun: true }))); continue; }
        const names = board.edges.filter((e) => e.to === t.id).map((e) => board.nodes.find((n) => n.id === e.from)?.title).filter(Boolean);
        this.log(board, 'trigger', names.length ? `When ${names.join(names.length > 1 && t.config.logic === 'any' ? ' or ' : ' and ')}` : t.title, `Fired (${t.state.fires} time${t.state.fires > 1 ? 's' : ''})`, { nodeId: t.id });
        for (const e of board.edges.filter((x) => x.from === t.id)) {
          const a = board.nodes.find((n) => n.id === e.to);
          if (a) report.actions.push(await this.runAction(board, a, { trigger: t, evidence }));
        }
      }
      if (!test) { board.lastRun = now; this.emit({ type: 'board', board }); }
      return report;
    } finally { this.busy.delete(board.id); }
  }

  evalTrigger(t, inputs, now, test = false) {
    const c = t.config;
    const st = test ? structuredClone(t.state || {}) : (t.state ||= {});
    if (!test) t.state = st;
    if (st.status === 'done') return false;
    if (c.from && now < Date.parse(c.from)) { st.status = 'scheduled'; return false; }
    if (c.until && now > Date.parse(c.until)) { st.status = 'expired'; return false; }
    const cond = !inputs.length ? true : c.logic === 'any' ? inputs.some((r) => r.value) : inputs.every((r) => r.value);
    const anyEvent = inputs.some((r) => r.event);
    let fire = false;
    if (c.mode === 'schedule') {
      const due = scheduleDue(c.schedule, st.lastSlot || 0, now);
      if (due) { st.lastSlot = now; fire = cond; }
    } else if (!inputs.length) fire = !!c.from; // "Add a time" with no signal: fires once the time is reached
    else if (c.mode === 'once') fire = cond;
    else fire = cond && (anyEvent || !st.lastCond) && (!st.lastFired || now - st.lastFired >= (c.cooldownMinutes ?? 60) * 60000);
    st.lastCond = cond;
    if (fire) {
      st.fires = (st.fires || 0) + 1; st.lastFired = now;
      st.status = c.mode === 'once' || (!inputs.length && c.mode !== 'schedule') || (c.maxFires && st.fires >= c.maxFires) ? 'done' : 'waiting';
    } else st.status = 'waiting';
    return fire;
  }

  // ----------------------------------------------------------- actions
  async runAction(board, a, { trigger, evidence } = {}) {
    const c = a.config;
    const st = (a.state ||= {});
    st.lastRun = this.now();
    try {
      if (c.kind === 'notify') {
        if (!/^https?:\/\//.test(c.url || '')) throw new Error('Notification URL missing');
        const text = `${board.name}: ${c.message || a.title}${evidence?.text ? `\n“${evidence.text.slice(0, 200)}”` : ''}`;
        const r = await this.fetch(c.url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text, content: text, board: board.name, action: a.title, trigger: trigger?.title, evidence }), signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error('Notification URL answered ' + r.status);
        st.result = 'Sent'; this.log(board, 'notify', a.title, 'Notification sent', { nodeId: a.id });
        return { id: a.id, ok: true };
      }
      const accountId = c.accountId || board.accountId || 'paper';
      const acct = this.account(accountId);
      const broker = this.broker(accountId);
      const asset = resolveAsset(c.asset, c.market);
      const live = broker.live;
      if (live && !this.settings.liveTrading) throw new Blocked(`Live trading is off (Settings → Safety). Nothing was sent to ${acct.name}.`);
      if (c.kind === 'close') {
        const open = this.db.positions.filter((p) => p.status === 'open' && p.boardId === board.id && p.asset.symbol === asset.symbol && (c.side === 'any' || p.side === c.side));
        if (!open.length) { const f = await broker.close({ asset, side: c.side === 'any' ? undefined : c.side }); this.log(board, 'close', a.title, `Closed ${f.qty} ${asset.symbol} at ${f.price ?? 'market'}`, { nodeId: a.id, fill: f }); return { id: a.id, ok: true, fill: f }; }
        for (const p of open) await this.closePosition(p, 'Close action', c.fraction / 100);
        return { id: a.id, ok: true };
      }
      let usd = c.amount.value;
      if (c.amount.type === 'pct') usd = ((await broker.balance()).free * c.amount.value) / 100;
      usd = Math.floor(usd * 100) / 100;
      if (live) {
        if (this.settings.maxOrderUsd && usd > this.settings.maxOrderUsd) throw new Blocked(`$${usd} is above the $${this.settings.maxOrderUsd} limit per order (Settings → Safety)`);
        if (this.settings.maxLeverage && c.leverage > this.settings.maxLeverage) throw new Blocked(`${c.leverage}× is above the ${this.settings.maxLeverage}× leverage limit (Settings → Safety)`);
        const lim = Number(this.settings.dailyLossLimitUsd);
        if (lim > 0 && this.lossToday() >= lim) throw new Blocked(`Daily loss limit of $${lim} reached: no new live trades today`);
      }
      if (c.side === 'sell') {
        const { price } = await this.market.price(asset);
        const f = await broker.close({ asset, side: 'long', qty: usd / price });
        st.result = `Sold ${fmtQty(f.qty)} ${asset.symbol}`;
        this.log(board, 'order', a.title, `${st.result} at ${f.price ?? price}`, { nodeId: a.id, fill: f, live });
        return { id: a.id, ok: true, fill: f };
      }
      const side = c.side === 'short' ? 'short' : 'long';
      const spot = c.side === 'buy';
      const { price } = await this.market.price(asset);
      const dir = side === 'long' ? 1 : -1;
      const steps = c.takeProfitSteps || [];
      const sl = c.stopLossPct ? price * (1 - (dir * c.stopLossPct) / 100) : null;
      const tp = c.takeProfitPct && !steps.length ? price * (1 + (dir * c.takeProfitPct) / 100) : null;
      const f = await broker.open({ asset, side, spot, usd, leverage: spot ? 1 : c.leverage, stopLossPrice: sl, takeProfitPrice: tp });
      const entry = f.price || price;
      const pos = {
        id: uid('p_'), boardId: board.id, actionId: a.id, accountId, platform: acct.platform, live, asset, side, qty: f.qty, initialQty: f.qty, entry, leverage: spot ? 1 : c.leverage, margin: usd,
        stopLossPrice: c.stopLossPct ? entry * (1 - (dir * c.stopLossPct) / 100) : null,
        takeProfitPrice: tp ? entry * (1 + (dir * c.takeProfitPct) / 100) : null,
        tpSteps: steps.map((s) => ({ price: entry * (1 + (dir * s.pct) / 100), pct: s.pct, sizePct: s.sizePct, done: false })),
        trailingStopPct: c.trailingStopPct || null, best: entry, native: f.nativeStops || false, orderId: f.orderId, status: 'open', openedAt: this.now()
      };
      this.db.positions.push(pos);
      st.result = `${side === 'long' ? (spot ? 'Bought' : 'Long') : 'Short'} ${fmtQty(f.qty)} ${asset.symbol} at ${fmtPx(entry)}`;
      const notes = (f.notes || []).length ? ` (${f.notes.join('; ')})` : '';
      this.log(board, 'order', a.title, `${live ? '' : '[paper] '}${st.result} · $${usd}${spot ? '' : ` at ${c.leverage}×`}${pos.stopLossPrice ? ` · stop ${fmtPx(pos.stopLossPrice)}` : ''}${notes}`, { nodeId: a.id, fill: f, live, positionId: pos.id });
      return { id: a.id, ok: true, fill: f, position: pos.id };
    } catch (e) {
      st.result = e.message;
      this.log(board, e instanceof Blocked ? 'blocked' : 'error', a.title, e.message, { nodeId: a.id });
      return { id: a.id, ok: false, error: e.message };
    } finally { this.emit({ type: 'board', board }); }
  }

  lossToday() {
    const start = new Date(this.now()); start.setHours(0, 0, 0, 0);
    const pnl = this.db.positions.filter((p) => p.live && p.closedAt >= start.getTime()).reduce((s, p) => s + (p.pnl || 0), 0);
    return Math.max(0, -pnl);
  }

  // ----------------------------------------------------------- position watch
  async monitor() {
    const open = this.db.positions.filter((p) => p.status === 'open');
    for (const p of open) {
      let price;
      try { price = (await this.market.price(p.asset)).price; } catch { continue; }
      p.mark = price;
      const dir = p.side === 'long' ? 1 : -1;
      if (dir * (price - p.best) > 0) p.best = price;
      if (p.trailingStopPct) {
        const trail = p.best * (1 - (dir * p.trailingStopPct) / 100);
        if (!p.stopLossPrice || dir * (trail - p.stopLossPrice) > 0) p.stopLossPrice = trail;
      }
      p.unrealized = dir * (price - p.entry) * p.qty;
      if (p.platform === 'paper' && p.leverage > 1 && p.unrealized <= -p.margin * (p.qty / p.initialQty)) { await this.closePosition(p, 'Liquidated', 1); continue; }
      const watchSl = p.native !== true && p.native !== 'sl';
      if (watchSl && p.stopLossPrice && dir * (price - p.stopLossPrice) <= 0) { await this.closePosition(p, 'Stop loss', 1); continue; }
      if (p.native !== true && p.takeProfitPrice && dir * (price - p.takeProfitPrice) >= 0) { await this.closePosition(p, 'Take profit', 1); continue; }
      for (const s of p.tpSteps || []) {
        if (s.done || dir * (price - s.price) < 0) continue;
        s.done = true;
        const last = p.tpSteps.every((x) => x.done);
        await this.closePosition(p, `Take profit +${s.pct}%`, last ? 1 : Math.min(1, (p.initialQty * s.sizePct) / 100 / p.qty));
        if (p.status !== 'open') break;
      }
    }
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

  async closePosition(p, reason, fraction = 1) {
    const board = this.db.boards.find((b) => b.id === p.boardId);
    try {
      const qty = fraction >= 0.999 ? p.qty : p.qty * fraction;
      const f = await this.broker(p.accountId).close({ asset: p.asset, side: p.side, qty });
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
    this.store.save();
    this.emit({ type: 'play', play });
    return play;
  }
}

class Blocked extends Error {}
const fmtPx = (n) => (n >= 1000 ? '$' + n.toLocaleString('en-US', { maximumFractionDigits: 2 }) : n >= 1 ? '$' + n.toFixed(2) : '$' + n.toPrecision(4));
const fmtQty = (n) => (n >= 100 ? n.toFixed(2) : n >= 1 ? n.toFixed(4) : n.toPrecision(4));

// Is a schedule slot due since the last one?
export function scheduleDue(s = {}, last, now) {
  if (s.everyMinutes) return !last || now - last >= s.everyMinutes * 60000 - 1000;
  const [h, m] = String(s.time || '09:00').split(':').map(Number);
  const slot = new Date(now); slot.setHours(h, m, 0, 0);
  if (slot.getTime() > now) slot.setDate(slot.getDate() - 1);
  const days = s.days?.length ? s.days : [0, 1, 2, 3, 4, 5, 6];
  if (!days.includes(slot.getDay())) return false;
  return slot.getTime() > (last || 0) && now - slot.getTime() < 6 * 3600000;
}
