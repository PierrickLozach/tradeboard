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

## Following a trader ("follow his recommendations")

Type it the way you would say it:

> The second @DrProfitCrypto tweets, follow his recommendations and trade futures at x5 leverage

The assistant asks for the amount per trade, then builds three blocks:

```
[Signal: trade calls from @DrProfitCrypto, checked every 30 s] → [Trigger: every new call] → [Action: follow the call, $1000, 5×]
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

### Reading X

X closed its free access (the widget timeline answers "rate limit exceeded" and the public Nitter mirrors are gone), so an X signal needs one of these (Settings → Data sources → **Save and test X**):

| Source | Cost | Notes |
|---|---|---|
| X API (official) bearer token | $0.005 per post read, pay per use (console.x.com → Billing) | Only posts newer than the last one are requested, so a quiet account costs almost nothing. "credits depleted" = add credit. |
| [twitterapi.io](https://twitterapi.io) key | $0.15 per 1,000 posts, at least $0.00015 per check (≈ $6.5/month every 60 s, ≈ $13/month every 30 s) | Checks search only for posts since the last one seen. $1 free to start. |
| RSS bridge you host (RSSHub, Nitter) | free | Needs its own X account cookie. |

Public **Telegram channels** (`t.me/<name>`) are read with no key.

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

**Signals** (what to watch)
- Price level: above, below, crosses above, crosses below.
- Price move: up, down or either way by X% within 15 min to 30 days.
- Indicators: RSI, price vs SMA/EMA, SMA/EMA crosses, on 1m to 1d candles.
- Posts on X, or a public Telegram channel. They can be read in two ways: **trade calls** (follow what he says, see above), or **one statement** (yes/no, e.g. "Elon says he is buying DOGE").
- News headlines (Google News search), or any RSS/Atom feed (blogs, Substack, Reddit `.rss`, YouTube channel feeds).
- Webhook: TradingView alerts or any script. Every webhook signal has its own secret URL `/hooks/<token>`.
- Date and time.

Text signals take a statement ("X recommends going long BTC") and optional keywords to skip obvious non-matches before the AI reads anything. The first check of a feed only learns what is already there, so old posts never fire a trade.

**Triggers** (when): once · every time (with a cooldown) · on a schedule (every N minutes/hours/days, or at a time of day on chosen days, for DCA) · a time window (not before / not after) · all or any of several signals · stop after N fires. A trigger with no signal and a "not before" time fires once at that time.

**Actions** (what)
- Long or short (leveraged) and buy or sell (spot). The amount is in dollars of margin or a % of the free balance.
- Leverage, stop loss %, take profit % or take profit in steps (e.g. +5% closes 50%, +10% closes the rest), and trailing stop.
- Follow the call: the coin and direction come from the post, the size and risk from you.
- Close a position.
- Send a notification (Slack, Discord, Teams, ntfy, Zapier/Make or any webhook).

Each action can use its own account, or the board's.

Every block can be edited, duplicated and deleted. Drag a block's header to move it, and drag from a port to the next block to link them. Click a link to remove it.

## Safety

- **Live trading is off** by default (Settings → Safety). While it is off, actions on real-money accounts are logged as *Blocked*. Paper, testnet and demo accounts always run.
- Limits for real-money accounts: maximum margin per order, maximum leverage, daily loss limit.
- Board **On** asks for confirmation when a real-money account is involved.
- Secrets (AI keys, exchange keys, X token) are encrypted with AES-256-GCM in `data/db.json` using `data/master.key`, or `TB_MASTER_KEY`. The browser only ever sees `••••1234`.
- The server listens on `127.0.0.1`. It refuses unknown `Host` headers (DNS rebinding) and cross-site `POST`/`PATCH`/`DELETE` requests. A strict CSP is set.
- Text signals: whatever a post or webhook says is only ever *judged* by the AI (yes/no). It can never change a board, an amount or an account.
- Nothing here is financial advice. Leverage can lose the whole margin.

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
npm test                     # 72 unit/integration tests (AI adapters, SigV4 vectors, engine, trade calls, X/Telegram sources, brokers incl. BloFin, API, security)
npm run test:browser:setup   # once: Playwright + Chromium in test/browser
npm run test:browser         # 19-step end-to-end test of the interface (incl. chat → follow board, a post → paper trade → his close)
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
  market/         prices and candles (ccxt public data, Yahoo Finance), RSI/SMA/EMA
  signals/        price, move, indicator, X, Telegram, RSS, news, webhook, time; calls.js = trade-call reader; sources.js = X/Telegram/feeds
public/           frontend (plain ES modules, no build step)
test/             node:test suites + Playwright UI test
```

## Not covered

- Real orders were tested only against mocked exchanges and broker APIs, never against a live or testnet account. Check every new account on its testnet or demo first.
- Spot accounts can't short; use futures (ccxt), margin, Alpaca stocks, OANDA or IBKR.
- Following calls depends on the AI reading posts correctly. Leverage amplifies every misreading, so start on paper and watch Plays for a while.
- An updated stop on a position whose stop sits on the exchange is watched by Tradeboard; the exchange's first stop order stays until it fires or you cancel it.
- No deposits ("Add money"): Tradeboard trades on the accounts you connect.
