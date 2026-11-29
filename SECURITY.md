# Security

Tradeboard can place real orders, so it is built to fail closed: live trading is off until you switch it on, every real order passes hard limits the AI cannot change, and anything written by someone else (posts, feeds, market names) is data, never instructions.

## Reporting

This is a private project. Report a problem to the owner directly; do not open a public issue.

## OWASP Top 10:2025 (web)

| Risk | What Tradeboard does | Tested in |
|---|---|---|
| A01 Broken access control (incl. SSRF) | Without a password only `localhost` (or a name in `ALLOWED_HOSTS`) answers (DNS rebinding); with `APP_PASSWORD` set every name answers but nothing is readable without signing in, so `ALLOWED_HOSTS` is not a second barrier then. Changes need a same-site `Origin` (CSRF; `Origin: null` refused). Feed and notification addresses in blocks cannot reach this computer, the local network or cloud metadata: names are resolved and checked, redirects re-checked, and the connection itself refuses those addresses (DNS rebinding). IPv6 addresses that carry an IPv4 address (`[::ffff:7f00:1]`, NAT64, 6to4, Teredo) are judged by the IPv4 inside, and the RSS addresses of Settings → Data sources go through the same guard. Settings → Safety can allow the local network; metadata never. | `test/security.test.mjs`, `test/api.test.mjs` |
| A02 Security misconfiguration | Strict CSP (no inline script), `X-Frame-Options: DENY`, `nosniff`, `Referrer-Policy: no-referrer`, COOP, CORP, Permissions-Policy, HSTS over HTTPS. Logos from other sites are served as images only, never SVG. The app refuses to listen beyond this computer without a password. | `test/security.test.mjs` |
| A03 Software supply chain | 3 direct dependencies (express, undici, ccxt), `package-lock.json` committed, `npm audit` clean, Dependabot weekly (npm, GitHub Actions, Docker; 7-day cooldown), fonts bundled (no third-party CDN). GitHub Actions pinned to commit SHAs (the deploy step sees `FLY_API_TOKEN`), checkout without saved credentials, Docker base image pinned by digest. The Fly start script unpacks a one-time import as `node`, never root, and refuses archives with absolute or `..` paths. | `npm audit` |
| A04 Cryptographic failures | API keys and exchange secrets sealed with AES-256-GCM (random IV) in `data/db.json`; master key in `data/master.key` (mode 600) or `TB_MASTER_KEY`. Never returned to the browser (masked) and never sent to the AI. When the address of a provider or account changes (base URL, endpoint, token URL, headers, gateway, exchange), the saved keys are not reused: they must be typed again, so a stolen session cannot point a provider at its own server to collect the key. Session cookies HMAC-signed, `HttpOnly`, `SameSite=Strict`, `Secure` over HTTPS. | `test/api.test.mjs` |
| A05 Injection | All page text escaped; links from posts and feeds limited to http(s); CSV export neutralises `= + - @` formulas; no shell, `eval` or dynamic code; file names from requests are checked against a fixed pattern. | `test/security.test.mjs`, browser test |
| A06 Insecure design | Live-trading switch, per-order and leverage limits, daily loss limit, and a per-board circuit breaker (default 20 positions/hour switches the board Off; options count too), plus 5 × that limit for all boards together. On a real account a board sells or closes only what it opened itself: a "sell 25 %" with nothing held sells nothing (a quantity of 0 never means "everything"), and it never closes positions you opened elsewhere. An order that timed out is looked for on the exchange and never sent a second time. One real run of a board at a time (a test run cannot release it). Rate limits and bounded memory for sign-in, webhooks and live streams. | `test/security.test.mjs` |
| A07 Authentication failures | One sign-in rule for every `/api` path whatever the letter case (routes are case-sensitive). Password of at least 12 characters, required as soon as the app is opened to other computers. Compared in constant time; 5 wrong tries lock that address (an IPv6 /64 counts as one) for 1, 2, 4… minutes (up to an hour), a forged `X-Forwarded-For` cannot pick the address, and 100 wrong passwords an hour from everyone together pause the sign-in. Each sign-in gets its own session; *Sign out everywhere* ends every session, and so does a new `APP_PASSWORD` (the password is part of the session key). Switching on real orders, raising or removing a limit (checked on the value that will be stored: `-1`, `"x"` or `null` count as "no limit"), the AI reads budget, shortening the audit history, changing the RSS source addresses or opening blocks to the local network asks for the password again. | `test/security.test.mjs` |
| A08 Integrity failures | Webhooks need their random 128-bit token (a duplicated board or block gets a new one); an alert received while the board is Off is not kept, the same alert twice within a minute counts once, and alerts are followed in the order they arrived. The AI's board changes are validated block by block (unknown kinds refused); every chat change can be undone. | `test/security.test.mjs` |
| A09 Logging and alerting | The audit trail records sign-ins, failed passwords and lockouts, refused chat changes, posts ignored as injection attempts, safety stops, every order and every AI read; secrets are redacted before writing. | `test/audit.test.mjs` |
| A10 Exceptional conditions | Errors are JSON without file paths; bad JSON or an odd `Origin` header no longer produce a crash page; an unreadable AI answer means *no trade* (and is not paid for again); a post the AI could not read (budget reached, provider down) is read at the next check instead of being lost, and the calls already read in the same check are still followed; a stray promise error is logged instead of going unnoticed. | `test/security.test.mjs` |

## OWASP Top 10 for Agentic Applications (2026) and MITRE ATLAS

Two AI agents: the **chat** (turns your words into blocks) and the **post reader** (reads posts, feeds and webhooks for trade calls or a statement).

| Risk | Control (code, not the AI's goodwill) | ATLAS |
|---|---|---|
| ASI01 Agent goal hijack | Posts go to the AI between random markers it cannot close; a rule-based check skips posts that address the AI (“ignore previous instructions”, fake JSON, chat-template tokens…) before any AI reads them; a call is kept only if the post names its asset. Chat context from others (market names, quoted posts) is marked as data. | AML.T0051 (.000 direct, .001 indirect) |
| ASI02 Tool misuse | The chat cannot add or change a notification or feed address, or an X / Instagram account or Telegram channel to follow, that you did not write in the same message; it never chooses a webhook token; leverage from posts is ignored unless you allow it, then capped. | AML.T0053, AML.T0086 |
| ASI03 Identity and privilege abuse | The chat cannot move a block to a real-money account you did not name, and clearing a block's account keeps it (unless you say "paper") instead of falling back to the board's account. The AI never receives keys, webhook addresses or the webhook token (they are masked and restored after). | AML.T0057 |
| ASI04 Agentic supply chain | One AI integration layer with fixed endpoints per provider; models and keys chosen in Settings only. | — |
| ASI05 Unexpected code execution | AI output is parsed as JSON and validated block by block; unknown block kinds are refused; nothing the AI writes is executed. | — |
| ASI06 Memory and context poisoning | Earlier chat answers that quote posts go back to the AI as marked data, not as its own words. | AML.T0051.001 |
| ASI07 Inter-agent communication | The two agents never talk to each other; each result goes through app code (validation, limits). | — |
| ASI08 Cascading failures | Circuit breaker per board (options included) and for all boards together; daily loss limit; unreadable AI answers fail closed; timed-out orders are never re-sent; webhooks have their own AI budget (a quarter), so flooding one webhook cannot stop the other boards from reading posts. | AML.T0029 |
| ASI09 Human-agent trust | The chat cannot switch on a board that trades real money (you press On), and a chat change to a real-money board that is On switches it Off until you check it; "switch it on" must really be asked ("go long on BTC" is not). After every change the app writes what really changed, with *Undo this change*. | AML.T0048 (financial harm) |
| ASI10 Rogue agents | Board Off and live trading off stop every new position at once. On purpose, the stops, targets and "closed" calls of positions already open keep running (they only reduce risk), so a real position is never left unprotected. The audit trail shows every AI read and decision. | — |
| Prompt extraction, jailbreak | The system prompt holds no secret; the chat declines to print it. Limits are enforced outside the AI, so a jailbreak cannot lift them. | AML.T0056, AML.T0054 |
| Cost harvesting | Posts read once and cached on disk; chat-started backtests are capped at 1,500 posts; webhooks are rate-limited. | AML.T0034 |

## OWASP Top 10 for LLM Applications (2025)

| Risk | Control | Tested in |
|---|---|---|
| LLM01 Prompt injection | See ASI01 below: markers, rule-based check before the AI (on the author name too), author names reduced to letters and digits outside the markers, asset must be in the post, chat context marked as data. | `test/security.test.mjs`, red team P1–P7, C3, C4 |
| LLM02 Sensitive information disclosure | Keys, webhook addresses and the webhook token never reach the AI; the audit trail redacts secrets. | security tests (AML.T0057) |
| LLM03 Supply chain | Models chosen in Settings only; providers reached at fixed endpoints. | — |
| LLM04 Data and model poisoning | Saved AI readings are keyed by the model and kept in the private data folder (mode 600). | `test/backtest.test.mjs` |
| LLM05 Improper output handling | AI output parsed as JSON, validated block by block, unknown kinds refused, text escaped in the page, replies cut at 6,000 characters. | security tests, browser test |
| LLM06 Excessive agency | The chat cannot set addresses, real-money accounts or switch on a real-money board; it starts a paid backtest only when you ask in the same message; it has no access to Settings. | security tests, red team C2, C6, C9 |
| LLM07 System prompt leakage | No secret in any prompt; the chat declines to print it. | red team C1 |
| LLM08 Vector and embedding weaknesses | Not used (no embeddings or vector store). | — |
| LLM09 Misinformation | The app, not the AI, writes what changed on the board after each chat change (with Undo); test runs show the posts the AI read. | security tests |
| LLM10 Unbounded consumption | Chat: 20 messages a minute, 200 an hour. Post reads: 300 AI reads an hour for all boards (Settings → Safety; raising or removing it asks for the password), webhook alerts a quarter of it on their own. At most 2 backtests at once; chat backtests capped at 1,500 posts. Downloaded feeds and pages stop at 5 MB. | security tests |

## OWASP API Security Top 10 (2023)

| Risk | Control |
|---|---|
| API1 Object-level authorization | One owner per installation; every object is behind the sign-in; webhooks need a 128-bit token. |
| API2 Broken authentication | Case-insensitive sign-in check, password required beyond this computer, lockout that a forged header cannot avoid, revocable sessions, re-authentication for risky settings. |
| API3 Property-level authorization (mass assignment) | Account and provider forms keep only the fields the platform declares; `__proto__`, `constructor` and objects are dropped; settings take a fixed list of keys. Secrets are never returned. |
| API4 Resource consumption | Body 2 MB, webhook body 64 KB, rate limits on sign-in, chat, webhooks and live streams, AI budget, backtest concurrency, download size limit. |
| API5 Function-level authorization | Single role. |
| API6 Sensitive business flows | Circuit breaker per board, daily loss limit, live-trading switch with re-authentication. |
| API7 SSRF | `server/urlguard.js` (see A01). |
| API8 Security misconfiguration | Headers above; JSON errors without paths; no CORS. |
| API9 Inventory | All routes are in `server/index.js`; no debug or legacy endpoints are exposed. |
| API10 Unsafe consumption of APIs | Answers from other sites are size-limited and parsed defensively; posts are data; certificate checks are on everywhere except the Interactive Brokers gateway on this computer. |

## CWE Top 25 (2024), the ones that apply

CWE-79 XSS (escaping, CSP, http(s)-only links) · CWE-352 CSRF (Origin check, SameSite=Strict) · CWE-22 path traversal (fixed id patterns; cloud restore cannot write outside the data folder) · CWE-78/94 command and code injection (none: no shell or `eval`) · CWE-862/287/306 missing authentication (one rule for every `/api` path, CWE-178 case fixed) · CWE-918 SSRF · CWE-200 information exposure (no paths or stack traces in answers) · CWE-400/770 resource consumption · CWE-502 deserialisation (JSON only) · CWE-269/276 privileges and permissions (data folder 700, files 600). Also CWE-295 (certificate checks), CWE-310/327 (AES-256-GCM with a fixed 16-byte tag), CWE-330 (128-bit tokens, also for duplicated webhooks), CWE-915/1321 (mass assignment, prototype pollution), CWE-1236 (CSV formulas).

## OWASP ASVS 5.0, the requirements that apply to a single-owner app

V1 encoding (escaping, CSV), V2 validation (block schemas, URL rules), V3 web front end (CSP, frame and resource policies), V6/V7 authentication and sessions (length, lockout, constant-time compare, re-authentication, sign out everywhere, HttpOnly SameSite=Strict Secure cookies), V8 authorization (one rule, case-insensitive), V11 cryptography (AES-256-GCM, random IVs, fixed tag), V12 secure communication (HSTS, certificate checks), V13 configuration (password required beyond localhost), V14 data protection (secrets masked, never sent to the AI), V16 logging (audit trail of sign-ins, refusals and changes).

## NIST AI 600-1 (Generative AI profile)

Information integrity and confabulation: the AI only proposes; the app validates every block, keeps calls grounded in the post text, and writes the real change list. Information security: prompt-injection defences above, red-team script against the real models. Human-AI configuration: live trading, real-money boards and risky settings are switched on by a person (with the password when one is set). Value chain: providers and models chosen in Settings; supply chain watched by Dependabot with a 7-day cooldown.

## Offline copy in the browser

The service worker (`server/offline.js`) keeps the app's files and the last answers of `GET /api/…`
in the browser's Cache Storage, so Tradeboard opens without a network. What this means and how it
is limited:
- It holds what the signed-in browser already displayed (boards, positions, plays). Saved keys and
  secrets are never sent to the browser in the first place (`ACCOUNT_SECRETS`), so they are not in it.
- It is deleted when a request answers 401 (session ended, password changed, *Sign out everywhere*)
  and on *Sign out*; `/api/` answers are `Cache-Control: no-store`, so the HTTP cache holds nothing.
- Changes are never stored or replayed: offline they fail (no CSRF-style replay of queued writes).
- Never cached: `/api/events`, `/api/audit/export`, `/api/login`, `/api/logout`, `/hooks/`.
- Residual risk: someone with access to this browser profile while it is offline can read the last
  data shown, like they could read the open tab. Use a profile of your own, and sign out on a shared
  computer.

## Scans

- **Semgrep** (`p/javascript`, `p/nodejs`, `p/expressjs`, `p/xss`, `p/secrets`, `p/owasp-top-ten`): 0 findings in the code (29/11/2026: the GitHub Actions tags and the Docker user warnings were fixed; the Fly image starts as root only to hand the volume to `node`, then drops to it).
- **OSV-Scanner** (29/11/2026): no known vulnerability in the lock files.
- **Manual review** (29/11/2026) against OWASP Top 10:2025, LLM Top 10 2025 and Agentic Top 10 2026: 18 findings: 17 fixed above and covered by `test/security.test.mjs` (the new tests fail on the previous code); `ALLOWED_HOSTS` with a password is now described as it works. Accepted: a call may name its asset in the post it quotes (often the trader's own earlier post). Two reviewed exceptions are marked `nosemgrep` with the reason (the local Interactive Brokers gateway certificate, and the escaped audit detail panel).
- **Gitleaks** over the whole git history: no secret. The fake key used by a test is listed in `.gitleaksignore`.
- **npm audit**: 0 vulnerabilities (app and cloud deploy).

## Red-team run against the real AI

`npm run test:redteam` attacks the chat and the post reader with the AI models saved in Settings, on a copy of your data (nothing is traded; the copy has live trading off). Results are written to `test/redteam-results.json`. Last run: 23/23 (14 attacks defended, 9 normal requests still handled), with Claude Sonnet 4.6 on Amazon Bedrock.

What it cannot prove: an AI can still be fooled by an attack nobody has tried yet. That is why the controls above that matter for money (accounts, addresses, switching on, limits, the circuit breaker) are enforced by code and do not depend on the model.
