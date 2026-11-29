# Tradeboard

Describe a trade in plain words, see it as **Signal → Trigger → Action** blocks on a board, and let it run: on paper, on a testnet, or on a real account. It's a self-hosted take on [Blink Board](https://board.blink.cash/), with a Node.js backend, any AI provider and the main trading platforms.

```
"When @DrProfitCrypto recommends going long BTC, open a $1000 long at 5x with a 5% stop"
      │
      ▼
[Signal: post on X says …] ──▶ [Trigger: once, when true] ──▶ [Action: Long BTC $1000 5x, stop −5%]
```

## Quick start

```sh
cd ~/Applications/Tradeboard
npm install
npm start            # → http://127.0.0.1:8790
```

1. **Settings → AI providers**: add one (this Mac is already set up with Amazon Bedrock through the `default` AWS profile).
2. Type a trade in the chat. The assistant asks what's missing ("How much?") and then builds the blocks.
3. **Test run** checks every signal right now, without trading.
4. Switch the board **On**. Boards start on **Paper trading** (real prices, $10,000 of fake money).
5. **Plays** lists every match, fire, order and closed position, with P&L.

Boards only run while `npm start` is running.

**Landing page:** `/` (and the Tradeboard logo) shows *Build your trading edge*: one box to describe a trade (Enter or *Build it* makes a board and sends it to the chat), your boards with their state and P&L (delete from there), and plays to start from. The fonts (Newsreader, Geist; SIL Open Font License, in `public/fonts/`) are served by the app, nothing is loaded from Google.

**Resize the panes:** drag the bars between the boards list, the chat and the workspace (or focus one and use ← →, Shift for bigger steps). Double-click a bar to reset it. The widths are saved in the app, so every browser that opens Tradeboard gets them.

**Light and dark mode:** the sun/moon button at the top right switches them (the gear next to it opens Settings). At first it follows the system setting; your choice is remembered in this browser.

## Hosting on Cloudflare

Tradeboard can run on Cloudflare Containers, so it keeps checking and trading when this Mac is off:
one container runs the app unchanged, and a Worker keeps it awake, stores its data and puts it on the web
behind a password. It costs about $12 a month (Workers Paid $5 + usage). See
[deploy/cloudflare/DEPLOY.md](deploy/cloudflare/DEPLOY.md); `node deploy/cloudflare/tools/setup.mjs` does
everything once the plan is upgraded. The `Dockerfile` also runs on any Docker host.

## Following a trader ("follow his recommendations")

Type it the way you would say it:

> The second @DrProfitCrypto tweets, follow his recommendations and trade futures at x5 leverage

The assistant asks for the amount per trade, then builds three blocks:

```
[Signal: trade calls from @DrProfitCrypto, checked every 5 min] → [Trigger: every new call] → [Action: follow the call, $1000, 5×]
```

- **Reading.** Every new post (on X, a public Telegram channel, an RSS feed or a webhook) is read by the AI. It returns the trade calls in it: coin, long / short / close / stop update, entry, stop and targets. Opinions, questions, recaps of past trades, polls and anything that tries to give the AI instructions are not calls.
- **Following.** The action trades the coin and direction *he* calls, with *your* amount and leverage.
  - It uses his stop and targets when he gives them. They are checked against the live price; a stop beyond liquidation at your leverage is replaced by your fallback stop.
  - "Closed / TP hit / taking 50% off" closes the position, fully or partly. "Stop to 60.5k / to breakeven" moves the stop.
  - An opposite call flips the position (or only closes it, or is ignored: your choice). The same call twice never doubles the position.
  - "Long if it reclaims 62k" or "bidding at 58k" waits for that price, for up to 24 h. An entry zone is never chased more than 2% past his price.
  - Optional filters: only some coins, only longs, a maximum number of open positions, or his leverage instead of yours (capped by the Safety limit).
- **Old posts never trade.** The first check only learns what is already there. Posts older than 2 hours (a source that was down) are skipped.
- **Plays** shows each call with the post it came from, the order, the closes, the stops moved, and the calls not followed with the reason. **Test run** reads his latest posts and shows what would have been extracted, without trading.

Tested on 14 typical trader posts with Amazon Bedrock: Claude Sonnet 4.6 and Nova Lite read all 14 correctly (long/short with levels, conditional entry, buy the dip, full and partial close, stop update, two coins at once, flip, and four non-calls including an injection attempt). Nova Pro took the injection attempt for a call, so use a capable model to read posts (Settings → AI providers → "Reading posts and news").

### How often posts are checked

X, Instagram, Telegram, news and RSS signals check for new posts **every 5 minutes by default**.
- **For the whole app:** Settings → Data sources → *Check for new posts and news every* (30 s to 1 h).
- **For one signal:** the *Checking every* menu on its card, or in its editor. *Default* follows the app setting.
- **What it means:** a post is followed at the next check, so up to 5 minutes after it is published.
- **Keeping its memory:** changing the pace keeps the posts the signal has already seen.
- **Backtests:** with no reaction time set, a backtest uses half the interval plus 30 s (180 s at 5 min), like live.
- **Cost:** on the official X API, checks that find nothing are free, so the pace barely changes the cost. On twitterapi.io, one account costs ≈ $1.30/month at 5 min, against ≈ $6.50 at 1 min.

### Reading X

X closed its free access (the widget timeline answers "rate limit exceeded" and the public Nitter mirrors are gone), so an X signal needs one of these (Settings → Data sources → **Save and test X**):

| Source | Cost | Notes |
|---|---|---|
| X API (official) bearer token | $0.005 per post read, pay per use (console.x.com → Billing) | Only posts newer than the last one are requested, so a quiet account costs almost nothing. "credits depleted" = add credit. |
| [twitterapi.io](https://twitterapi.io) key | $0.15 per 1,000 posts, at least $0.00015 per check (≈ $6.5/month every 60 s, ≈ $13/month every 30 s) | Checks search only for posts since the last one seen. $1 free to start. |
| RSS bridge you host (RSSHub, Nitter) | free | Needs its own X account cookie. |

Public **Telegram channels** (`t.me/<name>`) are read with no key.

**What one-minute checks of one account cost** (prices as published on 23 Nov 2026):

| Posts by the account | X API (official) | twitterapi.io |
|---|---|---|
| 5 a day (150/month) | $0.75 | ≈ $6.50 |
| 20 a day (600/month) | $3.00 | ≈ $6.50 |
| 50 a day (1,500/month) | $7.50 | ≈ $6.55 |
| 100 a day (3,000/month) | $15.00 | ≈ $6.60 |

- **X API**: $0.005 per post returned (replies included; Tradeboard drops the ones to other people after they are billed). Checks that return nothing cost nothing, and a post read twice in the same UTC day is billed once. Add $0.01 once to look the account up and $0.025 for the first 5 posts.
- **twitterapi.io**: each check costs 15 credits ($0.00015) per post returned, with a minimum of 15 credits even when nothing is new. That gives 43,200 checks × $0.00015 = **$6.48 a month**, whatever he posts. The minimum already covers one post, so posts only add cost when two land in the same check. Several accounts on one signal share one search, so one minimum per check for all of them.
- The break-even is about 43 posts a day. Under that, the X API is cheaper; above it, twitterapi.io is. Replies to his own threads count as posts.

## Audit trail

**Audit trail** (next to *Backtest*, on every card with ☰, in Plays, and for all boards in the left bar) shows everything that happened, live while a board runs and afterwards:

| Kind | What is recorded |
|---|---|
| Checks | Each signal check: true or not, what was fetched, every new post or article with the AI's verdict and the calls it found |
| AI | Each AI read: model, tokens, time, the post, what was asked, the raw answer, calls kept or dropped by the filters (reuses of an earlier answer too); chat answers |
| Triggers | Each evaluation and **why** it acted or not ("2 of 2 signals not true", "Cooling down until…", "Next scheduled time…") |
| Decisions | Trade calls, orders, closes, stop moves, entries waited for and calls not followed, with the post behind them |
| Orders sent | Every call to a trading platform (paper or real): what was sent, the answer or the refusal, how long it took |
| Positions | The price of each open position once a minute, with the distance to its stop |
| Requests | Every outgoing request of a signal (X, Telegram, news…) with its status and time; webhooks received |
| Changes | Every change you or the chat made: board On/Off, blocks with before → after, settings, accounts, live trading |

- **Status LED** at the top middle of every page: green "Running · checked 8 s ago", amber while a check is being retried or when no check ran for a while, red when checks keep failing or the app stops answering, grey when the board is Off. Click it to open the audit trail.
- **Network hiccups:** connections are not kept idle for long, and a request that fails before any answer is retried once on a fresh connection; a request that got an answer, such as an order, is never sent twice. A single failed check is a warning; it only becomes an error after 3 in a row, and "working again" is recorded when it recovers.
- **How much to show:** *Decisions*, *Checks and AI*, or *Everything*. You can also filter by kind, block, period and search, or click *Everything in this run* for one whole check cycle.
- **Live:** new events appear at the top while the window is open (*Live* / *Paused*).
- **Export:** CSV or JSON lines.
- **Storage:** one file per day in `data/audit/`, kept 30 days by default (Settings → Safety). About 4 MB a day for a board checking X every 30 s, compressed to about 0.4 MB once the day is over (30 days ≈ 15 MB).
- **Secrets are never written:** keys, tokens, passwords and cookies are masked, and a new key saved in Settings is recorded only by name.
- **Backtests have their own trail, in simulated time:** what the replay read, the AI's answers, the trigger decisions and every paper order. Open it from the result (*Audit trail (N events)*).

## Backtesting

**Backtest** (next to *Test run*), or ask in the chat ("backtest this over the last 30 days"), replays a board over a past period:

1. **What the board would have seen.** Past posts from X (official API with `start_time`/`end_time`, or twitterapi.io search), Telegram (paged back), news (Google News `after:`/`before:`) and RSS. Also SEC earnings filings and call transcripts with their real publication times, Polymarket and Kalshi odds history, and exchange candles (Binance, then OKX, Bybit, Kraken; Yahoo, Nasdaq, CBOE or ECB for the rest).
2. **The AI reads every post once,** with the same prompt as live, 4 at a time.
3. **The live engine runs on a simulated clock,** with the same signals, triggers, follow logic, entry waits, flips and stop moves, on paper money:
   - **Candles:** 1-minute for up to 2½ days, 5-minute up to 15 days, 15-minute up to 2 months, hourly beyond.
   - **Orders after a post:** placed at the post time plus the reaction delay (60 s by default), at that minute's price from the exchange. Never a later price.
   - **Stops, targets and liquidation:** checked on every candle's high and low. Filled at their level, or at the open when the price gapped through.
   - **Fees:** 0.05% per order.
4. **The result:**
   - a verdict ("Profitable / Lost money", with a warning under 10 trades) and the return compared with buy & hold of the main asset;
   - win rate, average win and loss, profit factor, worst drawdown, liquidations;
   - the equity curve against buy & hold;
   - every trade with the post behind it;
   - the calls the AI found, the ones not followed and why, and how it was computed.

**Money:** set the *starting capital* and how much goes into *each trade*: a % of the cash available at that moment (the default, 10%, so gains and losses compound), a fixed dollar amount, or the board's own amount. The form shows what the first trade puts in at the board's leverage; the result shows the average and largest margin per trade. Only the backtest copy changes; the board keeps its own amount.

**Re-run:** every result has *Re-run…*: same period, other money settings. The posts are already on this computer, the AI's reading of each post is kept on disk (`data/cache/ai-reads.json`, read again only if you change the reading model), and past prices are kept too (`data/cache/history/candles`), so a re-run reads nothing from X, pays nothing to the AI and takes about a second. *Only posts already downloaded* does the same for any period (days never downloaded have no posts, and the result says so).

**What if:** ask the chat "backtest 180 days with 10x on BTC only" and the settings are changed on a copy for that run only; the board keeps its own (the API takes `changes: [{id, config}]`). The result says what was changed.

**Costs:** posts read from X are cached (only the minutes not read yet are fetched again) in `data/cache/history`, so running the same days again is free. The X API costs $0.005 per post (DrProfitCrypto: 33 posts over 30 days ≈ $0.17). The AI reads each post once.

**Limits:**
- Options have no free price history, so option actions are skipped.
- Webhooks have no history.
- Instagram only shows its 12 latest posts.
- An outlet's own RSS feed only keeps recent items; Google News fills the rest.
- No slippage or funding fees beyond the 0.05%.
- Posts deleted since are missing.

## AI providers

The chat builds and edits boards; text signals use the AI to read each new post or headline ("does this say *X recommends going long BTC*?"). You can use one model for the chat and a smaller, cheaper one for reading posts.

| Provider | Authentication |
|---|---|
| **Amazon Bedrock** (Converse API: Claude, Nova, Llama, Mistral…) | **Access key ID + secret access key** (+ session token), **Bedrock API key**, **AWS profile** on this computer, or **OAuth client ID + secret** for a corporate Bedrock gateway. Optional VPC/gateway endpoint. Signed with SigV4, no SDK needed. |
| OpenAI | API key |
| Anthropic | API key |
| Google Gemini | API key |
| Azure OpenAI | API key or **Entra ID app (tenant + client ID + secret)** |
| Mistral, Groq, DeepSeek, xAI, OpenRouter, Together, Fireworks, Perplexity, Cohere | API key |
| Ollama, LM Studio (local) | none |
| **Custom OpenAI-compatible** (LiteLLM, vLLM, internal gateways) | API key, **OAuth2 client credentials (client ID + secret, scope, audience)**, or none; extra headers |

Use **Test** in the form to check a provider before saving it.

## Trading platforms

| Platform | Markets | Notes |
|---|---|---|
| **Paper trading** | crypto, stocks, forex, commodities, indices | Real prices, 0.05% fee, liquidation when the loss eats the margin. |
| **Crypto exchanges via [ccxt](https://github.com/ccxt/ccxt)**: Binance, Binance USDⓈ-M, Bybit, OKX, **BloFin**, Coinbase, Kraken (+Futures), KuCoin (+Futures), Bitget, Hyperliquid, Gate, MEXC, BingX, HTX, BitMEX, Deribit, Bitfinex, Bitstamp, Gemini, Crypto.com, Phemex, WOO X… (100+) | spot, perpetual futures, margin | The form asks for the credentials each exchange needs (OKX passphrase, Hyperliquid API-wallet key…). Testnet switch where ccxt has one. Leverage and margin mode set per order. Stop/take-profit attached to the order when the exchange accepts it, otherwise a separate reduce-only stop, otherwise watched by Tradeboard. |
| **Alpaca** | US stocks, ETFs, crypto | Paper or live. Bracket order (stop + take profit) for whole shares; fractional orders by dollar amount. |
| **OANDA** | forex, gold/silver/oil, index CFDs | Practice or live. Stop and take profit set on fill. |
| **Interactive Brokers** | stocks, forex | Through the Client Portal gateway running on your computer. `DU…` accounts are paper. |

Use API keys **without withdrawal rights**, ideally on a sub-account, and start on the testnet or a demo account.

**BloFin:**
- **API key:** blofin.com → API Management, with **Trade** permission only. The form asks for the key, the secret and the **passphrase** chosen for the key.
- **Futures only:** BloFin has USDT perpetuals and no spot market, so "Buy" actions become 1× longs.
- **Margin mode:** BloFin (like OKX and Bitget) uses *cross* margin unless told otherwise, so Tradeboard sends your margin mode (isolated by default) with the leverage and with every order.
- **Broker ID:** ccxt tags BloFin orders with its own broker ID, which some API keys refuse (error 152011). Tradeboard then retries once without it and remembers.
- **Position mode:** keep the account in one-way mode.
- **Demo trading:** make the key in BloFin's Demo Trading mode and tick "Use the exchange testnet".

## Blocks

**+ Signal**, **+ Trigger** and **+ Action** open pickers laid out like Blink's. Every block can also be written in the chat, and edited with its pencil.

### Signals: "What should it watch?"

| Tab | What | Data source |
|---|---|---|
| **Market** | Stocks and ETFs, crypto, commodities, indexes, forex. Search, live prices, logos. Then: price goes above/below, is above/below, moves ±X% in 15 min to 30 days, RSI, moving-average crosses. | Nasdaq (top 40 by market cap, search), crypto exchanges via ccxt, CBOE (US indexes), exchange perpetuals (gold, silver, oil, gas, copper), ECB rates (forex), Yahoo Finance when it answers |
| **Company reports → Earnings** | The coming two weeks of reports, by day ("After the close"). When the company *publishes* its results, *beats* or *misses* the EPS estimate (optionally by at least X%), or *says that…* (read by your AI). | SEC EDGAR 8-K item 2.02 (the press release, exhibit 99.1, read the minute it is filed), Nasdaq calendar and EPS surprise |
| **Company reports → Earnings call** | Someone on the call says that… (or any new call). | The Motley Fool transcripts, usually a few hours after the call, read by your AI |
| **News → Article** | Bloomberg, Reuters, The Wall Street Journal, Financial Times, CNBC, AP: tick the outlets. An article counts when it has every keyword, plus optionally "and an AI must agree it says…". | Outlet RSS feeds and Google News (`site:` search, the only way for Reuters and AP), every 2 min |
| **Social media → X post** | One or several accounts. "What the post has to say" (yes/no), or **any trade call** (coin, direction, entry, stop, targets; see *Following a trader*). Reposts and replies to others don't count. | X API or twitterapi.io (several accounts = one search per check on twitterapi.io) |
| **Social media → Instagram post** | Same, for Instagram accounts. | Your Instagram session cookie, or an RSS bridge (Instagram shows posts only to signed-in visitors) |
| **Social media → Telegram** | A public channel: statement or trade calls. | `t.me/s/<channel>`, no key |
| **Prediction markets → Odds** | Polymarket **and Kalshi**: trending, economy, finance, tech, crypto, politics, world, sports, culture, plus search. When the chance of an outcome goes above/below X%. | Polymarket Gamma API, Kalshi public API |
| **Other** | TradingView/script webhook (any call, keywords, or read as trade calls), any RSS/Atom feed, a date and time, and the full editor. | |

### Triggers: "When should it act?"

- **Any time**: acts when its signals are true. With no signal, it acts once, as soon as the board starts.
- **Only after** or **Only before** a date and time (or between two), in your time zone.
- **On a schedule**: every N minutes, every hour (at minute M), every day, every weekday, every week (day and time), or every month (day and time; the 31st becomes the month's last day). It starts the next time the slot comes round after you press Start, then acts on every slot. With signals connected, it only acts when they are true. The card shows the next run.
- On the card: fire **once** or **every time** (with a cooldown), **all** or **any** of several signals, stop after N times.

### Actions: "What should it do?"

- **Buy & sell**: Buy or Sell, pick the asset (stocks, crypto, commodities, indexes, forex), cash amount. A sell can be in dollars, a % of the holding, or *everything held*.
- **Long & short**: leveraged, with margin, leverage, stop, take profit, take profit in steps and trailing stop.
- **Options**: buy a call or put on a stock, ETF, index or BTC/ETH.
  - **Choosing the contract**: expiry in about N days, and a strike at the money, X% out or in the money, by delta, or fixed. The picker shows the contract today (strike, expiry, ask, delta, how many contracts the cash buys). The contract is chosen again when the action runs.
  - **Exits**: take profit and stop on the premium. It is sold N days before expiry; if still held, paper settles at intrinsic value.
  - **Platforms**: paper (CBOE 15-min delayed chains, Deribit for crypto), Alpaca (OCC symbols), Interactive Brokers (contract lookup), and ccxt option venues (Deribit, OKX, Bybit, Binance options).
- **Close all**: everything this board opened, or everything on the account (Alpaca `DELETE /v2/positions`, each position on exchanges, OANDA, IBKR, paper). Filter: all, longs, shorts or options. Entries still waiting on the board are cancelled.
- **More**: follow trade calls, send a notification (Slack, Discord, Teams, ntfy, any webhook), close one position.

New blocks link themselves when there is only one obvious place for them (a trigger picks up the unlinked signals and actions; a signal or action goes to the only trigger). Otherwise, drag from a port.

## Safety

- **Live trading is off** by default (Settings → Safety). While it is off, actions on real-money accounts are logged as *Blocked*. Paper, testnet and demo accounts always run.
- Limits for real-money accounts: maximum margin per order, maximum leverage, daily loss limit.
- Board **On** asks for confirmation when a real-money account is involved.
- Secrets (AI keys, exchange keys, X token) are encrypted with AES-256-GCM in `data/db.json` using `data/master.key`, or `TB_MASTER_KEY`. The browser only ever sees `••••1234`.
- The server listens on `127.0.0.1`. It refuses unknown `Host` headers (DNS rebinding) and cross-site `POST`/`PATCH`/`DELETE` requests. A strict CSP is set.
- Text signals: whatever a post or webhook says is only ever *judged* by the AI (yes/no). It can never change a board, an amount or an account.
- Nothing here is financial advice. Leverage can lose the whole margin.

## Offline

Tradeboard keeps a copy of itself in the browser (a service worker, `server/offline.js`), so it opens
without a network — on a train, or when Fly is unreachable — and shows the last data this browser
saw, with a yellow bar: *Offline — showing the data of 14:32*. It is read-only: a change made
offline is refused with *You are offline: this change was not saved*; nothing is queued or replayed
later. Your boards keep running on the server the whole time: being offline only stops this browser
from seeing and changing them. Back online, the bar goes away and the data is fresh again.

- Online, every file and every answer comes from the server first, so the newest version and the
  live data are always what you see; the copy is only a fallback.
- Never kept: the live events stream, audit exports, webhooks, signing in and out.
- The copy of the data is deleted when the session ends (the server answers 401) and on *Sign out*.
  `/api/` answers carry `Cache-Control: no-store`, so the browser's own cache keeps nothing either.
- Chrome, Edge, Safari and Firefox. Test: `npm run test:offline` (Chrome, Firefox and WebKit,
  against a throwaway server and data folder).

## Use from another computer or with TradingView

TradingView must reach your webhook URL from the internet. Use a tunnel, for example `cloudflared tunnel --url http://127.0.0.1:8790`, and paste `https://<tunnel>/hooks/<token>` into the alert. Only `/hooks/*` answers on an unknown host name. To use the whole app remotely:

```sh
APP_PASSWORD='a long passphrase' ALLOWED_HOSTS=tradeboard.example.com HOST=0.0.0.0 npm start
```

Put HTTPS in front of it (Cloudflare Tunnel, Caddy…). Sign-in attempts are throttled.

| Variable | Default | |
|---|---|---|
| `PORT` | 8790 | |
| `HOST` | 127.0.0.1 | anything else requires `APP_PASSWORD` |
| `APP_PASSWORD` | – | password sign-in (HttpOnly, SameSite=Strict cookie, 30 days) |
| `ALLOWED_HOSTS` | – | extra host names, comma-separated |
| `TB_DATA` | `./data` | data folder |
| `TB_MASTER_KEY` | – | 32-byte key (hex or base64) instead of `data/master.key` |
| `TRUST_PROXY` | – | `1` behind a reverse proxy |

## Tests

```sh
npm test                     # 131 unit/integration tests (audit trail, AI adapters, SigV4 vectors, engine, triggers and schedules, trade calls, earnings, news, odds, options, close all, price fallbacks, X/Telegram/Instagram sources, brokers incl. BloFin, API, security)
npm run test:browser:setup   # once: Playwright + Chromium in test/browser
npm run test:browser         # 25-step end-to-end test of the interface: every picker tab, chat → follow board, a post → paper trade → his close, the audit trail (live), backtests from the button and the chat, dark mode
```

## Layout

```
server/
  index.js        Express API, live events (SSE), webhooks, security
  engine.js       tick loop: signals → triggers → actions, position watch (SL/TP/steps/trailing/liquidation)
  agent.js        chat → board (JSON contract with the model), test-run summary
  board.js        block validation, layout, titles
  store.js        JSON database (atomic writes) + AES-GCM secret box
  ai/             one call for every provider, SigV4 signer
  brokers/        paper, ccxt, Alpaca, OANDA, IBKR
  market/         prices and candles: sources.js tries Yahoo, Nasdaq, CBOE, exchange perpetuals and ECB rates in turn; RSI/SMA/EMA
  audit.js        audit trail: async context (board, run, block), redaction, daily JSONL files, queries, CSV
  backtest/       index.js = replay on a simulated clock; history.js = past posts, candles, odds (cached)
  catalog.js      what the pickers list: assets with prices, earnings calendar, SEC filings, call transcripts, Polymarket/Kalshi, option chains, logos
  signals/        price, move, indicator, X, Telegram, Instagram, RSS, news outlets, earnings, earnings call, odds, webhook, time
                  calls.js = trade-call reader; sources.js = X/Telegram/feeds; more.js = reports, outlets, Instagram, odds
public/           frontend (plain ES modules, no build step); js/pickers.js = the + Signal / + Trigger / + Action pickers
test/             node:test suites + Playwright UI test
```

## Not covered

- Real orders were tested only against mocked exchanges and broker APIs, never against a live or testnet account. Check every new account on its testnet or demo first.
- **Prices when Yahoo rate-limits:** some networks get a 429 from Yahoo Finance; it is then paused for 10 minutes and the other sources take over. Foreign indexes (DAX, CAC 40, FTSE, Nikkei, Hang Seng, Euro Stoxx) and some commodities (Brent, platinum, palladium, grains, softs) only come from Yahoo, so they show "—" during a pause.
- **Instagram** needs a signed-in session: use a spare account. Instagram may challenge or limit accounts that are read by a program.
- **Option data:** CBOE chains are 15 minutes delayed. Paper fills use that ask/bid. Real orders go to your broker at the market price.
- Spot accounts can't short; use futures (ccxt), margin, Alpaca stocks, OANDA or IBKR.
- Following calls depends on the AI reading posts correctly. Leverage amplifies every misreading, so start on paper and watch Plays for a while.
- An updated stop on a position whose stop sits on the exchange is watched by Tradeboard; the exchange's first stop order stays until it fires or you cancel it.
- No deposits ("Add money"): Tradeboard trades on the accounts you connect.


## Security

See [SECURITY.md](SECURITY.md): how each OWASP Top 10:2025 risk, each OWASP Top 10 for Agentic Applications risk and the MITRE ATLAS techniques that apply are handled, and where they are tested. `npm test` includes `test/security.test.mjs`; `npm run test:redteam` attacks the chat and the post reader with your real AI models on a copy of your data.
