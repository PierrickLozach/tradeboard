// Backtest window: run a board over past days and read what would have happened.
import { api, modal, esc, toast, money, when, safeUrl } from './ui.js';
import { openAudit } from './audit.js';
import { attachHover } from './charthover.js';

const DAYS = [[7, '7 days'], [14, '14 days'], [30, '30 days'], [60, '60 days'], [90, '90 days'], [180, '180 days'], [365, '365 days']];
let current = null; // { el, jobId }

export function onBacktestEvent(job) {
  if (!current || current.jobId !== job.id) return;
  const box = current.el.querySelector('.bt-progress');
  if (box) { box.querySelector('.bt-phase').textContent = job.phase || ''; box.querySelector('.bt-bar i').style.width = Math.round((job.progress || 0) * 100) + '%'; }
  if (job.status === 'done') showResult(current.el, job.resultId);
  if (job.status === 'error') { current.el.querySelector('.bt-body').innerHTML = `<div class="callout red">The backtest failed: ${esc(job.error)}</div>${formHtml(current.board)}`; wireForm(current.el, current.board); }
}

export function openBacktest(board, S, resultId) {
  const el = modal({ title: `Backtest · ${board.name}`, wide: true, body: `<div class="bt-body"></div><div class="bt-history"></div>` });
  current = { el, board, jobId: null };
  const obs = new MutationObserver(() => { if (!el.isConnected) { obs.disconnect(); if (current?.el === el) current = null; } });
  obs.observe(document.querySelector('#modal-root'), { childList: true });
  if (resultId) showResult(el, resultId);
  else { el.querySelector('.bt-body').innerHTML = formHtml(board); wireForm(el, board); }
  loadHistory(el, board);
}

function needsX(board) { return board.nodes.some((n) => n.type === 'signal' && n.config.kind === 'x'); }
const fmtWhen = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// prev: the parameters of an earlier result, to run the same period again with other money settings
function formHtml(board, prev = null) {
  const x = needsX(board);
  return `${prev ? `<div class="callout blue">Re-running <b>${fmtWhen(prev.from)} → ${fmtWhen(prev.to)}</b>${prev.label ? ` with ${esc(prev.label)}` : ''}: the same posts${x ? ', already downloaded,' : ''} and the AI’s earlier readings are used again, so ${x ? 'nothing is read from X and ' : ''}nothing is paid twice. Change the money settings below.</div>` : `<p class="muted">Replays this board over a past period with the same rules: ${x ? 'the posts published at the time are read by your AI, ' : ''}orders are filled at the exchange prices of that moment, stops and targets are checked on every candle, on paper money. Nothing is traded.</p>`}
    <div class="field"><span>Period</span><div class="pk-pills" data-days>${prev ? '<button type="button" class="pk-pill on" data-d="same">Same period</button>' : ''}${DAYS.map(([d, l]) => `<button type="button" class="pk-pill ${d === 30 && !prev ? 'on' : ''}" data-d="${d}">${l}</button>`).join('')}<button type="button" class="pk-pill" data-d="custom">Dates…</button></div></div>
    <div class="grid2 bt-dates" hidden><label class="field"><span>From</span><input type="date" name="from"></label><label class="field"><span>To</span><input type="date" name="to"></label></div>
    <div class="grid2 bt-money">
      <label class="field"><span>Starting capital ($)</span><input name="startBalance" type="number" value="10000" min="100" step="100"></label>
      <label class="field"><span>Put into each trade</span><span class="bt-per"><input name="perValue" type="number" value="10" min="0.1" step="0.1" aria-label="Amount per trade"><select name="perType" aria-label="Unit"><option value="pct" selected>% of the cash</option><option value="usd">dollars</option><option value="board">as on the board</option></select></span></label>
    </div>
    <div class="bt-exposure muted" aria-live="polite"></div>
    <div class="grid3">
      <label class="field"><span>Reaction time after a post (s)</span><input name="latencySeconds" type="number" min="0" placeholder="automatic"><span class="hint">Empty: half the check interval plus 30 s (with checks every 5 min, 180 s), as live.</span></label>
      ${x ? `<label class="check bt-offline"><input type="checkbox" name="offline" ${prev ? 'checked' : ''}> Only posts already downloaded <span class="hint">No X request at all; days never downloaded have no posts.</span></label>` : ''}
      <label class="field"><span>Read at most (posts)</span><input name="maxPosts" type="number" value="400" min="10"><span class="hint">${x ? 'X API: $0.005 per post read (≤ $2 for 400). Posts already read are kept, so a second run over the same days is free.' : 'Posts and articles to read in the period.'}</span></label>
    </div>
    <div class="bt-actions"><button class="btn primary" data-run>Run the backtest</button></div>`;
}
// the board's own amount per trade and leverage, for the form and its explanation
function boardSizing(board) {
  const a = board.nodes.find((n) => n.type === 'action' && (n.config.kind === 'follow' || (n.config.kind === 'trade' && n.config.side !== 'sell')));
  if (!a) return null;
  const spot = a.config.kind === 'follow' ? a.config.instrument === 'spot' : ['buy', 'sell'].includes(a.config.side);
  return { amount: a.config.amount, leverage: spot ? 1 : Number(a.config.leverage) || 1, asset: a.config.kind === 'follow' ? (board.nodes.find((n) => n.type === 'signal' && n.config.assets?.length)?.config.assets[0] || 'the coin') : a.config.asset };
}
function wireForm(el, board, prev = null) {
  let days = prev ? 'same' : 30;
  const sz = boardSizing(board);
  const per = el.querySelector('[name=perType]'), val = el.querySelector('[name=perValue]'), cap = el.querySelector('[name=startBalance]'), out = el.querySelector('.bt-exposure');
  if (sz) per.querySelector('[value=board]').textContent = `as on the board (${sz.amount.type === 'pct' ? sz.amount.value + '% of the cash' : money(sz.amount.value, 0)})`;
  else per.querySelector('[value=board]').remove();
  const explain = () => {
    const c = Number(cap.value) || 0, v = Number(val.value) || 0, t = per.value;
    val.disabled = t === 'board';
    val.closest('.bt-per').classList.toggle('off', t === 'board');
    const amt = t === 'board' ? sz?.amount : { type: t, value: v };
    if (!amt || !c) { out.textContent = ''; return; }
    const first = amt.type === 'pct' ? (c * amt.value) / 100 : amt.value;
    const lev = sz?.leverage || 1;
    const share = c ? (first / c) * 100 : 0;
    out.innerHTML = `First trade: <b>${money(first, 0)}</b> of margin${lev > 1 ? ` × ${lev} = <b>${money(first * lev, 0)}</b> of ${esc(sz.asset)}` : ''} (${share.toFixed(share < 1 ? 2 : 0)}% of the capital).${amt.type === 'pct' ? ' Later trades use that share of the cash left at the time, so gains and losses compound.' : ' Every trade uses that amount, while the cash lasts.'}${first > c ? ' <span class="down">More than the capital: trades will be refused.</span>' : lev > 1 && amt.type === 'pct' && amt.value * lev >= 100 ? ` <span class="down">At ${lev}×, a ${(100 / lev).toFixed(0)}% move against a trade wipes out its margin.</span>` : ''}`;
  };
  if (prev) {
    cap.value = prev.startBalance;
    const pt = prev.perTrade;
    if (pt && !pt.fromBoard) { per.value = pt.type; val.value = pt.value; } else if (pt?.fromBoard && sz) per.value = 'board';
    const lat = el.querySelector('[name=latencySeconds]'); if (lat && prev.latencySeconds != null) lat.value = prev.latencySeconds;
    const mp = el.querySelector('[name=maxPosts]'); if (mp && prev.maxPosts) mp.value = prev.maxPosts;
  }
  for (const x of [per, val, cap]) x.addEventListener('input', explain);
  explain();
  const pills = el.querySelector('[data-days]');
  pills.addEventListener('click', (e) => {
    const b = e.target.closest('[data-d]'); if (!b) return;
    pills.querySelectorAll('.pk-pill').forEach((x) => x.classList.toggle('on', x === b));
    days = b.dataset.d;
    el.querySelector('.bt-dates').hidden = days !== 'custom';
  });
  el.querySelector('[data-run]').addEventListener('click', async () => {
    const v = (n) => el.querySelector(`[name=${n}]`).value;
    const body = { startBalance: Number(v('startBalance')), maxPosts: Number(v('maxPosts')) };
    if (!(body.startBalance >= 100)) return toast('Starting capital: at least $100', true);
    if (v('perType') !== 'board') {
      const amt = Number(v('perValue'));
      if (!(amt > 0)) return toast('Put into each trade: give an amount above 0', true);
      if (v('perType') === 'pct' && amt > 100) return toast('At most 100% of the cash per trade', true);
      body.perTrade = { type: v('perType'), value: amt };
    }
    if (v('latencySeconds') !== '') body.latencySeconds = Number(v('latencySeconds'));
    if (days === 'same') { body.from = prev.from; body.to = prev.to; if (prev.changes) body.changes = prev.changes; }
    else if (days === 'custom') { if (!v('from')) return toast('Pick the start date', true); body.from = v('from') + 'T00:00:00'; if (v('to')) body.to = v('to') + 'T23:59:59'; }
    else body.days = Number(days);
    if (el.querySelector('[name=offline]')?.checked) body.offline = true;
    try {
      const job = await api(`/api/boards/${board.id}/backtest`, { method: 'POST', body });
      current.jobId = job.id;
      el.querySelector('.bt-body').innerHTML = `<div class="bt-progress"><div class="bt-phase">${esc(job.phase)}</div><div class="bt-bar"><i></i></div><p class="muted">Collecting the past posts and prices, then replaying minute by minute. Usually 10 s to a minute.</p></div>`;
      el.querySelector('.bt-bar i').style.width = '2%';
      poll(el, job.id);
    } catch (e) { toast(e.message, true); }
  });
}
async function poll(el, id) {
  // the live events update the bar; polling is a fallback
  for (let i = 0; i < 900 && el.isConnected && current?.jobId === id; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const j = await api('/api/backtest-jobs/' + id).catch(() => null);
    if (!j) continue;
    onBacktestEvent(j);
    if (j.status !== 'running') return;
  }
}
async function loadHistory(el, board) {
  const list = await api(`/api/boards/${board.id}/backtests`).catch(() => []);
  const box = el.querySelector('.bt-history');
  box.innerHTML = list.length ? `<div class="section-title">Past backtests</div>${list.map((r) => `<button class="bt-past" data-id="${r.id}"><span>${when(r.at)} · ${Math.round(r.params.days)} days${r.params.label ? ` · ${esc(r.params.label)}` : ''}</span><b class="${r.summary.pnl >= 0 ? 'up' : 'down'}">${r.summary.pnl >= 0 ? '+' : '−'}${money(Math.abs(r.summary.pnl), 2)} (${r.summary.returnPct >= 0 ? '+' : ''}${r.summary.returnPct}%)</b><span class="muted">${r.summary.trades} trades</span></button>`).join('')}` : '';
  box.onclick = (e) => { const b = e.target.closest('[data-id]'); if (b) showResult(el, b.dataset.id); };
}

async function showResult(el, id) {
  const r = await api('/api/backtests/' + id).catch((e) => ({ error: e.message }));
  const body = el.querySelector('.bt-body');
  if (r.error) { body.innerHTML = `<div class="callout red">${esc(r.error)}</div>`; return; }
  const s = r.summary, p = r.params;
  const sign = (n) => (n >= 0 ? '+' : '−');
  const pct = (n) => (n == null ? '—' : `${n >= 0 ? '+' : ''}${n}%`);
  const stat = (label, value, cls = '') => `<div class="bt-stat"><span>${esc(label)}</span><b class="${cls}">${value}</b></div>`;
  body.innerHTML = `
    <div class="bt-verdict ${s.verdict.tone}">${esc(s.verdict.text)}</div>
    ${p.label ? `<div class="callout blue">Tested with: <b>${esc(p.label)}</b>. The board itself was not changed.</div>` : ''}<div class="muted bt-period">${new Date(p.from).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} → ${new Date(p.to).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })} · start ${money(p.startBalance, 0)}${p.perTrade ? ` · ${p.perTrade.type === 'pct' ? `${p.perTrade.value}% of the cash` : money(p.perTrade.value, 0)} per trade${p.perTrade.fromBoard ? ' (board)' : ''}` : ''} · reaction ${p.latencySeconds} s${p.readsReused || p.readsNew ? ` · AI ${p.readsNew ? `${p.readsNew} read, ` : ''}${p.readsReused} reused` : ''}${p.offline ? ' · no X request' : ''} · ${esc(p.timeframe)} candles</div>
    <div class="bt-stats">
      ${stat('Profit / loss', `${sign(s.pnl)}${money(Math.abs(s.pnl), 2)}`, s.pnl >= 0 ? 'up' : 'down')}
      ${stat('Return', pct(s.returnPct), s.returnPct >= 0 ? 'up' : 'down')}
      ${stat(s.benchmark ? `${s.benchmark.asset} buy & hold` : 'Buy & hold', s.benchmark ? pct(s.benchmark.returnPct) : '—', s.benchmark ? (s.benchmark.returnPct >= 0 ? 'up' : 'down') : '')}
      ${stat('Trades', `${s.trades} <small>${s.wins} won · ${s.losses} lost${s.openAtEnd ? ` · ${s.openAtEnd} open` : ''}</small>`)}
      ${stat('Win rate', s.winRate == null ? '—' : s.winRate + '%')}
      ${stat('Avg win / loss', `${s.avgWin == null ? '—' : money(s.avgWin, 2)} / ${s.avgLoss == null ? '—' : '−' + money(Math.abs(s.avgLoss), 2)}`)}
      ${stat('Profit factor', s.profitFactor == null ? '—' : s.profitFactor)}
      ${s.avgMargin != null ? stat('Margin per trade', `${money(s.avgMargin, 0)} <small>average · largest ${money(s.maxMargin, 0)}</small>`) : ''}
      ${stat('Worst drawdown', s.maxDrawdownPct ? '−' + s.maxDrawdownPct + '%' : '0%', s.maxDrawdownPct > 10 ? 'down' : '')}
      ${s.postsRead ? stat('Posts read', `${s.postsRead} <small>${s.calls} calls · ${s.skipped} not followed</small>`) : ''}
      ${s.liquidations ? stat('Liquidations', s.liquidations, 'down') : ''}
    </div>
    ${equityChart(r)}
    <div class="section-title">Trades</div>
    ${r.trades.length ? `<div class="bt-table"><table><thead><tr><th>Opened</th><th>Trade</th><th>Entry → exit</th><th>How it ended</th><th class="r">P&amp;L</th></tr></thead><tbody>${r.trades.map((t) => `<tr>
      <td>${when(t.openedAt)}</td>
      <td><b>${t.side === 'long' ? 'Long' : 'Short'} ${esc(t.asset)}</b> ${t.leverage > 1 ? t.leverage + '×' : ''} ${money(t.margin, 0)}${t.post ? `<div class="bt-post">“${esc(t.post.text.slice(0, 140))}”${t.post.url ? ` <a href="${safeUrl(t.post.url)}" target="_blank" rel="noopener noreferrer">post</a>` : ''}</div>` : ''}</td>
      <td>${money(t.entry)} → ${t.exit == null ? '—' : money(t.exit)}</td>
      <td>${esc(t.reason || '')}${t.closedAt ? `<div class="muted">${when(t.closedAt)}</div>` : ''}</td>
      <td class="r ${t.pnl >= 0 ? 'up' : 'down'}">${sign(t.pnl)}${money(Math.abs(t.pnl), 2)}${t.pnlPct != null ? `<div class="muted">${pct(t.pnlPct)} of margin</div>` : ''}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No trade was opened in this period.</p>'}
    ${r.calls.length ? `<details class="bt-more"><summary>Trade calls the AI found (${r.calls.length})</summary>${r.calls.map((c) => `<div class="bt-line"><span class="muted">${when(c.at)}</span> <b>${esc(c.text)}</b>${c.post ? ` — “${esc(c.post.text.slice(0, 160))}”${c.post.url ? ` <a href="${safeUrl(c.post.url)}" target="_blank" rel="noopener noreferrer">post</a>` : ''}` : ''}</div>`).join('')}</details>` : ''}
    ${r.skipped.length ? `<details class="bt-more"><summary>Not followed, and why (${r.skipped.length})</summary>${r.skipped.map((c) => `<div class="bt-line"><span class="muted">${when(c.at)}</span> ${esc(c.text)}</div>`).join('')}</details>` : ''}
    <details class="bt-more" open><summary>How this was computed</summary><ul class="bt-notes">${r.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul><p class="muted">Past results do not predict future ones. A backtest cannot see slippage on fast moves, exchange outages or posts deleted since.</p></details>
    <div class="bt-actions"><button class="btn primary" data-rerun title="Same period, posts and AI readings; change the money settings">Re-run…</button><button class="btn" data-again>New backtest</button>${r.auditCount ? `<button class="btn" data-bt-audit>Audit trail (${r.auditCount} events)</button>` : ''}</div>`;
  wireEquityHover(body.querySelector('.bt-chart'), r);
  body.querySelector('[data-again]').addEventListener('click', () => { body.innerHTML = formHtml(current.board); wireForm(el, current.board); });
  body.querySelector('[data-rerun]').addEventListener('click', () => { body.innerHTML = formHtml(current.board, p); wireForm(el, current.board, p); body.scrollIntoView?.({ block: 'start' }); });
  body.querySelector('[data-bt-audit]')?.addEventListener('click', () => openAudit({ board: current.board, backtest: { id: r.id, title: `${Math.round(p.days)} days${p.label ? ' · ' + p.label : ''}` }, level: 'info' }));
  loadHistory(el, current.board);
}

function equityChart(r) {
  const eq = r.equity || [];
  if (eq.length < 2) return '';
  const bm = r.benchmark || [];
  const all = [...eq.map((x) => x[1]), ...bm.map((x) => x[1])];
  const min = Math.min(...all), max = Math.max(...all);
  const W = 800, H = 180, pad = 8;
  const t0 = eq[0][0], t1 = eq.at(-1)[0];
  const x = (t) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v) => pad + (1 - (v - min) / (max - min || 1)) * (H - 2 * pad);
  const line = (pts) => pts.map(([t, v], i) => `${i ? 'L' : 'M'}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join('');
  const start = r.params.startBalance;
  const d = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
  return `<div class="bt-chart"><div class="bt-legend"><span class="k eq ${eq.at(-1)[1] >= start ? 'up' : 'down'}"></span> This board <span class="k bm"></span> ${esc(r.summary.benchmark?.asset || '')} buy &amp; hold <span class="muted">· ${money(min, 0)} to ${money(max, 0)}</span></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img" aria-label="Equity over the period">
      <line x1="0" x2="${W}" y1="${y(start).toFixed(1)}" y2="${y(start).toFixed(1)}" class="chart-grid" stroke-dasharray="3 4" vector-effect="non-scaling-stroke"/>
      ${bm.length ? `<path d="${line(bm)}" fill="none" class="chart-bench" stroke-width="1.3" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>` : ''}
      <path d="${line(eq)}" fill="none" class="${eq.at(-1)[1] >= start ? 'up-stroke' : 'down-stroke'}" stroke-width="1.8" vector-effect="non-scaling-stroke"/>
      ${r.trades.map((t) => `<circle cx="${x(Math.min(t1, Math.max(t0, t.openedAt))).toFixed(1)}" cy="${H - 4}" r="3" class="${t.pnl >= 0 ? 'up-fill' : 'down-fill'}"><title>${esc((t.side === 'long' ? 'Long ' : 'Short ') + t.asset)} ${t.pnl >= 0 ? '+' : '−'}$${Math.abs(t.pnl).toFixed(2)}</title></circle>`).join('')}
    </svg><div class="axis"><span>${d(t0)}</span><span>${d((t0 + t1) / 2)}</span><span>${d(t1)}</span></div></div>`;
}

// hover on the equity chart: the board's value, buy & hold, the gap, and the trades opened or closed around that time
function wireEquityHover(wrap, r) {
  const eq = r.equity || [];
  if (!wrap || eq.length < 2) return;
  const bm = r.benchmark || [];
  const start = r.params.startBalance;
  const all = [...eq.map((x) => x[1]), ...bm.map((x) => x[1])];
  const min = Math.min(...all), max = Math.max(...all);
  const H = 180, pad = 8;
  const y = (v) => pad + (1 - (v - min) / (max - min || 1)) * (H - 2 * pad);
  const pct = (v) => `${v >= start ? '+' : '−'}${Math.abs(((v - start) / start) * 100).toFixed(2)}%`;
  const fmt = (v) => `${money(v, 0)} <small class="${v >= start ? 'up' : 'down'}">${pct(v)}</small>`;
  const asset = r.summary.benchmark?.asset || '';
  const tradeLine = (t, what) => `<span class="${t.pnl >= 0 ? 'up' : 'down'}">●</span> ${what} ${t.side === 'long' ? 'long' : 'short'} ${esc(t.asset)} ${t.leverage > 1 ? t.leverage + '× ' : ''}${money(t.margin, 0)}${what === 'Closed' ? ` · ${t.pnl >= 0 ? '+' : '−'}${money(Math.abs(t.pnl), 2)}` : ''}`;
  const marks = [];
  for (const t of r.trades) { marks.push({ t: t.openedAt, html: tradeLine(t, 'Opened') }); if (t.closedAt) marks.push({ t: t.closedAt, html: tradeLine(t, 'Closed') }); }
  const bmAt = (t) => { if (!bm.length) return null; let lo = 0, hi = bm.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bm[m][0] <= t) lo = m; else hi = m; } return Math.abs(bm[lo][0] - t) <= Math.abs(bm[hi][0] - t) ? bm[lo][1] : bm[hi][1]; };
  const eqAt = (t) => { let best = eq[0]; for (const p of eq) { if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p; } return best[1]; };
  attachHover(wrap, {
    t0: eq[0][0], t1: eq.at(-1)[0], y,
    series: [
      { name: 'This board', points: eq, cls: eq.at(-1)[1] >= start ? 'up' : 'down', fmt },
      ...(bm.length ? [{ name: `${asset} buy & hold`, points: bm, cls: 'bm', fmt }] : [])
    ],
    fmtTime: (t) => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
    extra: (t) => { const b = bmAt(t); if (b == null) return ''; const d = eqAt(t) - b; return `${d >= 0 ? 'Ahead of' : 'Behind'} holding by <b class="${d >= 0 ? 'up' : 'down'}">${money(Math.abs(d), 0)}</b>`; },
    marks
  });
}
