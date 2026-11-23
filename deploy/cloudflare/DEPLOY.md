# Tradeboard on Cloudflare

Tradeboard runs day and night: it checks posts every few minutes, follows prices for stops, keeps a live
connection to the page, and writes its audit trail. A Worker on its own (like quicktou.ch) only runs for
the length of a request, so Tradeboard uses **Cloudflare Containers**. The Node app runs unchanged in one
container, and a small Worker in front of it does three things:

- **Keeps it awake.** A Durable Object starts the container and wakes it every minute, plus a cron every
  5 minutes as a backup, so it runs when nobody has the page open. If Cloudflare moves it to another
  machine, it is started again within a minute.
- **Keeps its data.** The container's disk is wiped at every restart, so the data folder (boards,
  encrypted keys, audit trail, backtests, post cache) is saved in the Durable Object's SQLite storage.
  Changed files are saved every 15 s, only the new lines of the audit files are sent, and everything is
  saved on shutdown. At each start the app restores all of it before it does anything. If the store does
  not answer, the app refuses to start, so an empty disk never overwrites your data.
- **Puts it on the web** at `https://tradeboard.<your-subdomain>.workers.dev`, and later on your own domain.

```
browser ──▶ Worker ──▶ Durable Object ──▶ container :8080  (server/index.js)
                          │   ▲
          SQLite store ◀──┘   └── the container saves its files through http://10.254.254.254/store
```

## Cost (Workers Paid plan)

The account is on the free plan today; Containers need **Workers Paid: $5/month**. quicktou.ch stays the same.

Usage for one container running 24/7 (≈ 2.63 million seconds a month), at Cloudflare's rates:

| | Size | Included | Extra per month |
|---|---|---|---|
| Memory | 1 GiB (the app uses ≈ 150–300 MB; a 180-day backtest needs more) | 25 GiB-hours | (2,628,000 − 90,000) GiB-s × $0.0000025 = **$6.35** |
| Disk | 4 GB | 200 GB-hours | (10,512,000 − 720,000) GB-s × $0.00000007 = **$0.69** |
| CPU | ¼ vCPU, billed on use only | 375 vCPU-minutes | measured ≈ 0.1 % of a core ≈ 50 vCPU-minutes: **$0** |
| Durable Object, Worker, storage, egress | | | within the included amounts: **$0** |

**About $12 a month in total ($5 + $6.35 + $0.69).** With 512 MiB (`MEMORY_MIB` in wrangler.jsonc) it
is about **$8.40**. Memory is billed for the whole time the container runs, whether it works or not.

## Deploy

1. **Upgrade the account to Workers Paid:** https://dash.cloudflare.com/?to=/:account/workers/plans (Docker Desktop must be running for the image build).
2. **Run the setup:**
   ```sh
   cd deploy/cloudflare
   npm install
   node tools/setup.mjs            # or: --password 'your choice'   --no-aws   --no-import
   ```
   It deploys, then sets the secrets:
   - `TB_MASTER_KEY` = the key in `data/master.key`, so the saved API keys still decrypt;
   - `APP_PASSWORD` = generated and printed once, unless you give one;
   - `ADMIN_TOKEN` = for the import, kept in `deploy/cloudflare/.admin-token`;
   - the AWS keys of the `default` profile, for Bedrock.

   It then waits for the app to answer and copies your data (it asks first). After the copy, this Mac's
   copy is marked as moved (`data/.moved-to-cloud`): it keeps its files but no longer checks or trades,
   so no order is ever placed twice. Delete that file to run it on the Mac again.
3. **Open the address it prints and sign in** with the password.

Later:
- **Your own domain:** uncomment `routes` in `wrangler.jsonc` (like quicktou.ch) and run `npx wrangler deploy`.
- **A new version of the app:** `npx wrangler deploy`. The new image is used at the next restart; to restart now:
  `curl -X POST -H "authorization: Bearer $(cat .admin-token)" https://…/__admin/restart`.
- **Logs:** `npx wrangler tail`, or the dashboard (Workers → tradeboard → Logs). The app's own audit trail works as on the Mac.
- **Status:** `curl -H "authorization: Bearer $(cat .admin-token)" https://…/__admin/status`.

## Test it on this Mac first

`npx wrangler dev` runs the Worker, the Durable Object and the container locally with Docker. Put
`TB_MASTER_KEY`, `APP_PASSWORD` and `ADMIN_TOKEN` in `.dev.vars`, then import a copy of your data with
`node tools/import-data.mjs --url http://127.0.0.1:8787 --token <ADMIN_TOKEN> --data <copy>`.
Switch the boards Off in that copy, or both copies will check X.

## What changes compared with the Mac

- **Sign-in:** the app is on the internet, so a password is required (`APP_PASSWORD`). The session
  cookie is `Secure`, `HttpOnly`, `SameSite=Strict`, and there are 5 tries before a one-minute lock.
  For a second lock, put Cloudflare Access (free for up to 50 people) in front of the address.
- **Exchange IP allow-lists:** a container has no fixed outgoing IP address, so an exchange API key
  limited to one IP (often advised on BloFin) cannot be used from Cloudflare. Use a key with Trade
  permission only and no withdrawal, without an IP limit.
- **Where it runs:** Cloudflare starts the container near the first request, so in Europe for you. A
  market data source that blocks some countries (Binance blocks the US) or data centers (Yahoo already
  rate-limits) may answer differently than at home. The app falls back to other sources, and the audit
  trail shows which one answered.
- **Bedrock:** the AWS keys travel as Worker secrets. A separate IAM user limited to
  `bedrock:InvokeModel` is safer than the `default` profile's keys.
- **Up to 15 s of changes can be lost** if Cloudflare kills the machine without warning (it normally
  sends SIGTERM and waits up to 15 minutes, and the app saves on SIGTERM). A live order is always on the
  exchange with its stop, and the app finds open positions there again within 5 minutes.
