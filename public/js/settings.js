// Settings: AI providers, trading accounts, data sources, safety.
import { api, modal, esc, field, formValues, wireShowIf, toast, confirmBox, money } from './ui.js';

export function openSettings(S, refresh, tab = 'ai') {
  const el = modal({ title: 'Settings', wide: true, body: `<div class="set-tabs">${[['ai', 'AI providers'], ['accounts', 'Trading accounts'], ['data', 'Data sources'], ['safety', 'Safety']].map(([k, l]) => `<button data-tab="${k}" class="${k === tab ? 'on' : ''}">${l}</button>`).join('')}</div><div id="set-body" class="body"></div>` });
  el.querySelector('.body').classList.remove('body');
  const show = async (t) => {
    tab = t;
    el.querySelectorAll('.set-tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
    await refresh();
    const body = el.querySelector('#set-body');
    if (t === 'ai') aiTab(body, S, () => show('ai'));
    if (t === 'accounts') accountsTab(body, S, () => show('accounts'));
    if (t === 'data') dataTab(body, S, refresh);
    if (t === 'safety') safetyTab(body, S, refresh);
  };
  el.querySelector('.set-tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) show(b.dataset.tab); });
  show(tab);
}

// ----------------------------------------------------------------- AI
function aiTab(body, S, again) {
  const ps = S.state.providers, set = S.state.settings;
  const opts = (sel) => ps.map((p) => `<option value="${p.id}" ${sel === p.id ? 'selected' : ''}>${esc(p.name)} · ${esc(p.model)}</option>`).join('');
  body.innerHTML = `
    <p class="muted">The chat uses an AI to build boards, and signals on posts and news use it to read each new item. Keys are encrypted on this computer and never shown again.</p>
    <div class="list">${ps.map((p) => `<div class="item"><div class="grow"><div class="n">${esc(p.name)} ${set.defaultProviderId === p.id ? '<span class="badge green">Chat</span>' : ''} ${set.judgeProviderId === p.id ? '<span class="badge">Reads posts</span>' : ''}</div><div class="s">${esc(S.meta.ai.find((c) => c.type === p.type)?.label || p.type)} · ${esc(p.model)}${p.config?.region ? ' · ' + esc(p.config.region) : ''}${p.config?.auth ? ' · ' + esc(p.config.auth) : ''}</div></div>
      <button class="btn small" data-test="${p.id}">Test</button><button class="btn small" data-edit="${p.id}">Edit</button><button class="btn small danger" data-del="${p.id}">Remove</button></div>`).join('') || '<div class="empty-note">No AI provider yet.</div>'}</div>
    <div><button class="btn primary" data-add>+ Add an AI provider</button></div>
    ${ps.length ? `<div class="grid2"><label class="field"><span>Chat and board building</span><select data-setting="defaultProviderId">${opts(set.defaultProviderId)}</select></label>
    <label class="field"><span>Reading posts and news</span><select data-setting="judgeProviderId"><option value="">Same as the chat</option>${opts(set.judgeProviderId)}</select><span class="hint">A small fast model is enough here (Haiku, Nova Lite, GPT-4.1 mini, Gemini Flash).</span></label></div>` : ''}`;
  body.onclick = async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.add != null) return providerForm(S, null, again);
    if (t.dataset.edit) return providerForm(S, ps.find((p) => p.id === t.dataset.edit), again);
    if (t.dataset.del && await confirmBox('Remove this provider?', 'Its keys are deleted from this computer.', 'Remove', true)) { await api('/api/providers/' + t.dataset.del, { method: 'DELETE' }); again(); }
    if (t.dataset.test) { t.disabled = true; t.textContent = 'Testing…'; try { const r = await api('/api/providers/test', { method: 'POST', body: { id: t.dataset.test } }); toast(`Works: “${r.reply}” in ${r.ms} ms`); } catch (err) { toast(err.message, true); } t.disabled = false; t.textContent = 'Test'; }
  };
  body.onchange = async (e) => { const s = e.target.dataset.setting; if (s) { await api('/api/settings', { method: 'PATCH', body: { [s]: e.target.value || null } }); toast('Saved'); } };
}

function providerForm(S, p, done) {
  const cats = S.meta.ai;
  let type = p?.type || 'openai';
  const render = (el) => {
    const cat = cats.find((c) => c.type === type);
    const vals = { ...(p?.type === type ? p.config : {}) };
    el.querySelector('#pfields').innerHTML = `
      <label class="field"><span>Name</span><input name="name" value="${esc(p?.type === type ? p.name : cat.label)}"></label>
      <label class="field"><span>${esc(cat.modelLabel || 'Model')}</span><input name="model" list="models" value="${esc(p?.type === type ? p.model : cat.defaultModel)}" spellcheck="false" autocomplete="off"><datalist id="models">${(cat.models || []).map((m) => `<option value="${esc(m)}">`).join('')}</datalist>${type === 'bedrock' ? '<span class="hint">Model ID or inference profile, e.g. us.anthropic.claude-sonnet-4-5-20250929-v1:0 or eu.amazon.nova-pro-v1:0. The model must be enabled in your AWS account and region.</span>' : ''}</label>
      ${cat.fields.map((f) => field(f, vals[f.name], { secretSet: p?.type === type ? p.secrets?.[f.name] : '' })).join('')}`;
    wireShowIf(el.querySelector('#pfields'));
  };
  const el = modal({
    title: p ? 'Edit AI provider' : 'Add an AI provider',
    body: `<label class="field"><span>Provider</span><select name="type" ${p ? 'disabled' : ''}>${cats.map((c) => `<option value="${c.type}" ${c.type === type ? 'selected' : ''}>${esc(c.label)}</option>`).join('')}</select></label><div id="pfields" class="body" style-reset></div>`,
    left: [{ label: 'Test', act: 'test' }],
    buttons: [{ label: 'Cancel', act: 'cancel' }, { label: 'Save', act: 'save', kind: 'primary' }],
    onOpen: (m) => {
      m.querySelector('#pfields').classList.remove('body');
      m.querySelector('#pfields').classList.add('list');
      render(m);
      m.querySelector('[name=type]').addEventListener('change', (e) => { type = e.target.value; render(m); });
    },
    onAction: async (act, m) => {
      const v = formValues(m.querySelector('#pfields'));
      const payload = { ...v, type };
      if (act === 'test') {
        const r = await api('/api/providers/test', { method: 'POST', body: p ? { ...payload, id: p.id } : payload });
        toast(`Works: “${r.reply}” in ${r.ms} ms`);
        return false;
      }
      if (p) await api('/api/providers/' + p.id, { method: 'PATCH', body: payload });
      else await api('/api/providers', { method: 'POST', body: payload });
      toast('Saved');
      done();
    }
  });
  void el;
}

// ----------------------------------------------------------------- accounts
function accountsTab(body, S, again) {
  const accs = S.state.accounts;
  body.innerHTML = `
    <p class="muted">Boards trade on one of these accounts. Paper trading uses real prices and fake money. Give exchanges an API key <b>without withdrawal rights</b>, and prefer a sub-account.</p>
    <div class="list">${accs.map((a) => `<div class="item" data-acc="${a.id}"><div class="grow"><div class="n">${esc(a.name)} ${a.platform === 'paper' ? '<span class="badge">Simulated</span>' : isTest(a) ? '<span class="badge">Testnet / demo</span>' : '<span class="badge amber">Real money</span>'}</div><div class="s" data-bal>…</div></div>
      ${a.platform === 'paper' ? '<button class="btn small" data-reset>Reset</button>' : `<button class="btn small" data-edit="${a.id}">Edit</button><button class="btn small danger" data-del="${a.id}">Remove</button>`}</div>`).join('')}</div>
    <div><button class="btn primary" data-add>+ Connect an account</button></div>`;
  for (const a of accs) {
    api(`/api/accounts/${a.id}/overview`).then((o) => {
      const s = body.querySelector(`[data-acc="${a.id}"] [data-bal]`);
      if (s) s.textContent = `${platformLabel(S, a)} · balance ${money(o.balance.total)} ${o.balance.currency !== 'USD' ? o.balance.currency : ''} (free ${money(o.balance.free)})${Array.isArray(o.positions) && o.positions.length ? ` · ${o.positions.length} open position(s)` : ''}`;
    }).catch((e) => { const s = body.querySelector(`[data-acc="${a.id}"] [data-bal]`); if (s) s.textContent = `${platformLabel(S, a)} · ${e.message}`; });
  }
  body.onclick = async (e) => {
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.add != null) return accountForm(S, null, again);
    if (t.dataset.edit) return accountForm(S, accs.find((a) => a.id === t.dataset.edit), again);
    if (t.dataset.del && await confirmBox('Remove this account?', 'Its keys are deleted from this computer. Boards using it go back to paper trading.', 'Remove', true)) { try { await api('/api/accounts/' + t.dataset.del, { method: 'DELETE' }); again(); } catch (err) { toast(err.message, true); } }
    if (t.dataset.reset != null && await confirmBox('Reset paper trading?', 'Paper positions are closed and the balance goes back to $10,000.', 'Reset')) { await api('/api/accounts/paper/reset', { method: 'POST', body: { balance: 10000 } }); again(); }
  };
}
const isTest = (a) => a.config?.sandbox === true || (a.platform === 'alpaca' && a.config?.paper !== false) || (a.platform === 'oanda' && a.config?.practice !== false) || (a.platform === 'ibkr' && /^DU/.test(a.config?.accountId || ''));
const platformLabel = (S, a) => (a.platform === 'ccxt' ? S.meta.exchanges.find((x) => x.id === a.config.exchange)?.name || a.config.exchange : S.meta.platforms.find((p) => p.platform === a.platform)?.label.split(' (')[0]);

function accountForm(S, a, done) {
  let platform = a?.platform || 'ccxt';
  const ex = S.meta.exchanges;
  const render = (m) => {
    const P = S.meta.platforms.find((p) => p.platform === platform);
    const vals = a?.platform === platform ? a.config : {};
    let html = `<label class="field"><span>Name</span><input name="name" value="${esc(a?.name || '')}" placeholder="${esc(P.label.split(' (')[0])}"></label>`;
    for (const f of P.fields) {
      if (f.kind === 'exchange') {
        const cur = vals.exchange || 'binance';
        html += `<label class="field"><span>Exchange</span><select name="exchange"><optgroup label="Popular">${ex.filter((x) => x.popular).map((x) => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup><optgroup label="All exchanges">${ex.filter((x) => !x.popular).map((x) => `<option value="${x.id}" ${x.id === cur ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</optgroup></select></label><div id="excreds" class="list"></div>`;
      } else html += field(f, vals[f.name], { secretSet: a?.secrets?.[f.name] });
    }
    m.querySelector('#afields').innerHTML = html;
    const exSel = m.querySelector('[name=exchange]');
    const creds = () => {
      const e = ex.find((x) => x.id === exSel.value);
      const labels = { apiKey: 'API key', secret: 'API secret', password: 'Passphrase', uid: 'User ID', walletAddress: 'Wallet address', privateKey: 'Private key (API wallet key, never your main wallet)', login: 'Login', twofa: '2FA secret', token: 'Token' };
      m.querySelector('#excreds').innerHTML = (e?.credentials?.length ? e.credentials : ['apiKey', 'secret']).map((k) => field({ name: k, label: labels[k] || k, secret: true }, '', { secretSet: a?.secrets?.[k] })).join('') + (e && !e.sandbox ? '<span class="hint">This exchange has no testnet in ccxt: “Use the exchange testnet” is ignored.</span>' : '') + (e && !e.futures ? '<span class="hint">No futures on this exchange through ccxt: only Buy/Sell (spot) actions work.</span>' : '');
    };
    if (exSel) { exSel.addEventListener('change', creds); creds(); }
    wireShowIf(m.querySelector('#afields'));
  };
  modal({
    title: a ? 'Edit account' : 'Connect a trading account',
    body: `<label class="field"><span>Platform</span><select name="platform" ${a ? 'disabled' : ''}>${S.meta.platforms.filter((p) => p.platform !== 'paper').map((p) => `<option value="${p.platform}" ${p.platform === platform ? 'selected' : ''}>${esc(p.label)}</option>`).join('')}</select></label><div id="afields" class="list"></div>
      <div class="callout">Use API keys with trading rights only, never withdrawal rights. Start on the testnet or a demo account.</div>`,
    buttons: [{ label: 'Cancel', act: 'cancel' }, { label: 'Save and check', act: 'save', kind: 'primary' }],
    onOpen: (m) => { render(m); m.querySelector('[name=platform]').addEventListener('change', (e) => { platform = e.target.value; render(m); }); },
    onAction: async (act, m) => {
      const v = formValues(m.querySelector('#afields'));
      if (!v.name) delete v.name;
      const saved = a ? await api('/api/accounts/' + a.id, { method: 'PATCH', body: v }) : await api('/api/accounts', { method: 'POST', body: { ...v, platform } });
      try { const o = await api(`/api/accounts/${saved.id}/overview`); toast(`Connected: balance ${money(o.balance.total)} ${o.balance.currency}`); }
      catch (e) { toast(`Saved, but the check failed: ${e.message}`, true); }
      done();
    }
  });
}

// ----------------------------------------------------------------- data sources
function dataTab(body, S, refresh) {
  const s = S.state.settings;
  const ex = S.meta.exchanges.filter((x) => x.popular);
  body.innerHTML = `
    <label class="field"><span>X (Twitter) API bearer token</span><input name="xBearerToken" type="password" autocomplete="new-password" placeholder="${esc(s.xBearerToken ? s.xBearerToken + ' (saved — leave empty to keep)' : 'AAAAAAAAAAAAAAAAAAAAA…')}"><span class="hint">From developer.x.com → your app → Keys and tokens → Bearer token. Needed for “Post on X” signals. The free tier only allows a few reads a month, so the Basic tier is advised for live use.</span></label>
    <label class="field"><span>Or an RSS bridge for X</span><input name="xRssTemplate" value="${esc(s.xRssTemplate || '')}" placeholder="https://rsshub.example.com/twitter/user/{handle}"><span class="hint">Used when no token is set. {handle} is replaced by the account name. Public Nitter instances are mostly gone; a self-hosted RSSHub works.</span></label>
    <label class="field"><span>Crypto prices from</span><select name="marketExchange">${ex.map((x) => `<option value="${x.id}" ${x.id === s.marketExchange ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select><span class="hint">Public data, no key. Falls back to OKX, Kraken, Coinbase if unreachable. Stocks, forex, indices and commodities come from Yahoo Finance.</span></label>
    <div><button class="btn primary" data-save>Save</button></div>`;
  body.onclick = async (e) => {
    if (!e.target.closest('[data-save]')) return;
    const v = formValues(body);
    if (!v.xBearerToken) delete v.xBearerToken;
    await api('/api/settings', { method: 'PATCH', body: v });
    await refresh();
    toast('Saved');
  };
}

// ----------------------------------------------------------------- safety
function safetyTab(body, S, refresh) {
  const s = S.state.settings;
  body.innerHTML = `
    <div class="${s.liveTrading ? 'callout red' : 'callout blue'}">${s.liveTrading ? '<b>Live trading is ON.</b> Boards that use a real-money account place real orders.' : '<b>Live trading is OFF.</b> Boards on real-money accounts only log what they would have done. Paper, testnet and demo accounts always run.'}</div>
    <label class="check"><input type="checkbox" name="liveTrading" ${s.liveTrading ? 'checked' : ''}> Allow real orders on real-money accounts</label>
    <div class="grid3">
      <label class="field"><span>Max per order (USD margin)</span><input name="maxOrderUsd" type="number" value="${s.maxOrderUsd}"></label>
      <label class="field"><span>Max leverage</span><input name="maxLeverage" type="number" value="${s.maxLeverage}"></label>
      <label class="field"><span>Daily loss limit (USD, 0 = none)</span><input name="dailyLossLimitUsd" type="number" value="${s.dailyLossLimitUsd}"></label>
    </div>
    <label class="field"><span>Check boards every (seconds)</span><input name="tickSeconds" type="number" min="5" value="${s.tickSeconds}"><span class="hint">Stops and take profits that the exchange does not hold are watched at this pace. Tradeboard must keep running for boards to work.</span></label>
    <p class="hint muted">Limits apply to real-money accounts. Nothing here is financial advice; leverage can lose the whole margin.</p>
    <div><button class="btn primary" data-save>Save</button></div>`;
  body.onclick = async (e) => {
    if (!e.target.closest('[data-save]')) return;
    const v = formValues(body);
    if (v.liveTrading && !s.liveTrading && !(await confirmBox('Allow real orders?', 'Boards on real-money accounts will place real orders when they fire, with the limits set here.', 'Allow real orders', true))) return;
    await api('/api/settings', { method: 'PATCH', body: v });
    await refresh();
    toast('Saved');
    safetyTab(body, S, refresh);
  };
}
