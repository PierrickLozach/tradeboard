# Tradeboard on Fly.io

- App `tradeboard-pierrick`, region Paris (`cdg`), one always-on `shared-cpu-1x` 512 MB machine, 1 GB volume `tb_data` on `/data`.
- Address: https://tradeboard-pierrick.fly.dev (sign-in password in the Mac keychain: "Tradeboard (Fly.io)").
- Cost: about $4.40 per 30 days, inside the Free plan's $5/month once a card is on file (fly.io → Billing).
- Secrets (fly secrets): `TB_MASTER_KEY` (encrypts saved keys; not on the volume), `APP_PASSWORD`, `ALLOWED_HOSTS`.

Updates: push to `main` → GitHub Actions runs the tests → if they pass, `flyctl deploy` (built by Fly, not locally).
The deploy token is the `FLY_API_TOKEN` repository secret (app-scoped, expires after a year: `fly tokens create deploy -a tradeboard-pierrick`).

Useful commands:
- logs: `fly logs -a tradeboard-pierrick`
- shell: `fly ssh console -a tradeboard-pierrick`
- one-time data import: upload `/data/import.tgz` (`fly ssh sftp shell`), then `fly machine restart`
- roll back: `fly releases -a tradeboard-pierrick`, then `fly deploy --image <previous image>`
