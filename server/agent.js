// The chat: plain words in, a board (signals → triggers → actions) out.
import { complete, parseJson } from './ai/index.js';
import { applyGraph, boardForAI } from './board.js';
import { CRYPTO, ALIASES, resolveAsset } from './market/index.js';

export const AGENT_SYSTEM = `You are the assistant of Tradeboard, an app where people describe a trade in plain words and you turn it into blocks on a board.

A board is a graph: SIGNAL blocks (things to watch) → TRIGGER blocks (when to fire) → ACTION blocks (what to do).
Edges go signal→trigger and trigger→action only. One trigger can take several signals (logic "all" or "any") and feed several actions.

SIGNAL config (field "config"), one of:
- {"kind":"price","asset":"BTC","op":"above|below|crosses_above|crosses_below","value":65000}
- {"kind":"change","asset":"ETH","direction":"up|down|either","pct":5,"window":"15m|1h|4h|24h|7d|30d"}
- {"kind":"indicator","asset":"SOL","indicator":"rsi","timeframe":"1h","period":14,"op":"below","value":30}
  indicator can be "rsi", "sma"/"ema" (price vs moving average, uses "period", op above/below/crosses_*), "sma_cross"/"ema_cross" (uses "fast","slow", op crosses_above = golden cross).
  timeframe: 1m 5m 15m 30m 1h 4h 1d
- {"kind":"x","handle":"DrProfitCrypto","statement":"DrProfitCrypto recommends going long BTC"}  (a post on X; an AI reads each new post and checks that it says the statement)
- {"kind":"news","query":"SEC bitcoin ETF","statement":"The SEC approves a spot Solana ETF"}  (Google News headlines)
- {"kind":"rss","url":"https://…/feed","statement":"…"}  (any RSS/Atom feed: blogs, Substack, YouTube channel feeds, Reddit .rss)
- {"kind":"webhook","statement":""}  (TradingView alert or any script POSTing to the board's URL; empty statement = any call fires)
- {"kind":"time","at":"2026-12-01T09:00:00Z"}
Optional on text signals: "keywords":["btc|bitcoin","long"] (every entry must appear; "|" = alternatives) to pre-filter before the AI reads the post.
Assets: crypto tickers (BTC, ETH, SOL…), US stocks/ETFs (AAPL, NVDA, SPY), forex pairs (EUR/USD), commodities (GC=F gold, CL=F oil), indices (^GSPC, ^NDX, ^FCHI). Add "market" only when ambiguous.

TRIGGER config:
- {"logic":"all|any","mode":"once|every|schedule"}  "once" = fires the first time, then stops. "every" = fires each time it becomes true, with "cooldownMinutes" (default 60). "schedule" = fires on a schedule (DCA) when its signals hold (or always when it has no signal): "schedule":{"everyMinutes":1440} or "schedule":{"time":"09:00","days":[1,2,3,4,5]} (0 = Sunday, local time).
- optional "from"/"until" ISO dates (a time window), optional "maxFires".
- A trigger with no signal and a "from" date fires once at that time.

ACTION config:
- trade: {"kind":"trade","asset":"BTC","side":"long|short|buy|sell","amount":{"type":"usd|pct","value":1000},"leverage":5,"stopLossPct":5,"takeProfitPct":10,"takeProfitSteps":[{"pct":5,"sizePct":50},{"pct":10,"sizePct":50}],"trailingStopPct":null}
  "long"/"short" = leveraged position (futures/margin); "buy"/"sell" = spot, no leverage. amount "usd" = dollars of margin; "pct" = percent of the account's free balance. Leverage multiplies the position: $1000 at 5x = $5000 position.
  stopLossPct/takeProfitPct are price moves in percent from entry. Use takeProfitSteps OR takeProfitPct, not both. null = none.
- close: {"kind":"close","asset":"BTC","side":"long|short|any","fraction":100}
- notify: {"kind":"notify","url":"https://hooks.slack.com/…","message":"…"}  (Slack, Discord, Teams, ntfy or any webhook)
- optional "accountId" to send to a specific trading account (else the board's account).

Every node: {"id":"short-stable-id","type":"signal|trigger|action","title":"short human title","config":{…}}.
Titles: signal = what is watched ("DrProfitCrypto recommends going long BTC", "BTC drops 5% in 24h"); trigger = leave "" (the app writes it); action = "Long BTC", "Buy $100 of ETH".

How to work:
- Ask ONE short question when something essential is missing (most often: how much money, or which asset/direction). Do not build until you know the amount, unless the user said to pick defaults.
- A text signal watches ONE specific statement. When the user wants "follow whatever he recommends", explain that each rule watches one statement and ask which coins and which directions (one rule per direction), or build long+short rules for the coin they named.
- With leverage above 2x and no stop loss, add a sensible default stop (5%) and say so, with what it means in money: stop% × leverage = loss on the margin.
- Never invent prices: use the current prices given below when choosing levels.
- When you change the board, return the COMPLETE new graph (all nodes and edges), keeping ids of blocks that stay. Keep the board name short (e.g. "DrProfitCrypto BTC long/short 5x").
- Do not turn the board on unless the user asks; when they ask, set "status":"on" (or "off" to stop it).
- Plain, direct English (or the user's language). No markdown headings. Short paragraphs.

Answer with ONE JSON object only:
{"reply":"what you tell the user","rules":[{"title":"When … , …","detail":"$1000 at 5x."}],"board":null or {"name":"…","nodes":[…],"edges":[{"from":"id","to":"id"}]},"status":null or "on" or "off"}
"rules" = one plain-English line per trigger of the new board (only when "board" is not null), detail = amounts and risk in a few words.`;

function mentionedAssets(text, board) {
  const out = new Set();
  for (const n of board.nodes) if (n.config?.asset) out.add(n.config.asset);
  for (const w of String(text).match(/\$?[A-Za-z^][A-Za-z0-9=/]{1,9}/g) || []) {
    const s = w.replace(/^\$/, '').toUpperCase();
    if (CRYPTO.has(s) || ALIASES[s] || /^\$[A-Za-z]{1,5}$/.test(w) || /^[A-Z]{3}\/[A-Z]{3}$/.test(s)) out.add(s);
  }
  return [...out].slice(0, 8);
}

export async function chat({ engine, board, text, provider }) {
  if (!provider) {
    return { reply: 'No AI provider is connected yet. Add one in Settings → AI providers (OpenAI, Anthropic, Gemini, Amazon Bedrock, Azure, Mistral, Groq, Ollama…). Meanwhile you can build the board by hand with + Signal, + Trigger and + Action.', changed: false };
  }
  const prices = [];
  await Promise.all(mentionedAssets(text, board).map(async (s) => {
    try { const p = await engine.market.price(resolveAsset(s)); prices.push(`${s}: ${p.price} (${p.change24h != null ? p.change24h.toFixed(2) + '% 24h' : ''})`); } catch {}
  }));
  const accounts = [{ id: 'paper', name: 'Paper trading', platform: 'paper' }, ...engine.db.accounts.map((a) => ({ id: a.id, name: a.name, platform: a.platform === 'ccxt' ? a.config.exchange : a.platform }))];
  const context = `Now: ${new Date().toISOString()}
Board account: ${board.accountId || 'paper'}. Accounts: ${JSON.stringify(accounts)}
Current prices: ${prices.join('; ') || 'none asked'}
Current board: ${boardForAI(board)}`;
  const history = board.chat.slice(-16).map((m) => ({ role: m.role, content: m.role === 'assistant' ? m.text + (m.rules?.length ? '\n[rules shown: ' + m.rules.map((r) => r.title).join(' | ') + ']' : '') : m.text }));
  const messages = [...history, { role: 'user', content: `${context}\n\nUser: ${text}` }];
  let out;
  for (let attempt = 0; attempt < 2; attempt++) {
    const r = await complete(provider, { system: AGENT_SYSTEM, messages, json: true, maxTokens: 4000 }, engine.fetch);
    try { out = parseJson(r.text); break; }
    catch (e) {
      if (attempt) throw new Error('The AI did not answer in the expected format: ' + e.message);
      messages.push({ role: 'assistant', content: r.text }, { role: 'user', content: 'That was not valid JSON. Answer again with the JSON object only.' });
    }
  }
  const result = { reply: String(out.reply || '').trim() || 'Done.', rules: [], changed: false };
  if (out.board && Array.isArray(out.board.nodes)) {
    const backup = { nodes: board.nodes, edges: board.edges, name: board.name };
    try {
      applyGraph(board, out.board);
      if (out.board.name) board.name = String(out.board.name).slice(0, 80);
      result.changed = true;
      result.rules = (Array.isArray(out.rules) ? out.rules : []).slice(0, 12).map((r) => ({ title: String(r.title || '').slice(0, 300), detail: String(r.detail || '').slice(0, 300) }));
    } catch (e) {
      Object.assign(board, backup);
      result.reply += `\n\n(I could not apply that change: ${e.message})`;
    }
  }
  if (out.status === 'on' || out.status === 'off') result.status = out.status;
  return result;
}

// Plain-English summary of a test run, appended to the chat after a change
export function describeTest(report) {
  if (!report) return '';
  const lines = [];
  const errs = report.signals.filter((s) => s.error);
  const seenErr = new Set();
  const text = report.signals.filter((s) => !s.error && s.checked);
  for (const s of errs) { if (seenErr.has(s.error)) { lines.push(`“${s.title}”: same.`); continue; } seenErr.add(s.error); lines.push(`“${s.title}” could not be checked: ${s.error}.`); }
  const live = report.signals.filter((s) => !s.error && !s.checked);
  
  for (const s of live) lines.push(`“${s.title}”: ${s.value ? 'true right now' : 'not yet'} (${s.detail}).`);
  for (const s of text) {
    const hit = s.checked.find((c) => c.match);
    if (hit) lines.push(`“${s.title}”: a recent item already matches (“${hit.text.slice(0, 120)}”). Old items never fire a trade; only new ones do.`);
    else if (s.checked.length) lines.push(`“${s.title}”: none of the ${s.checked.length} latest items match, so nothing would trade right now.`);
    else lines.push(`“${s.title}”: no items found to test yet.`);
  }
  const would = report.triggers.filter((t) => t.fire);
  if (would.length && !text.length) lines.push(`${would.length === 1 ? 'One trigger' : would.length + ' triggers'} would fire now if the board were on.`);
  return lines.length ? 'Test run:\n' + lines.map((l) => '• ' + l).join('\n') : '';
}
