# Tradeboard on the Synology NAS (BestNAS, DS923+)

Updates are automatic: `git push` to `main` → GitHub runs the tests → if they pass, the `release` branch moves →
within 5 minutes the NAS pulls it, rebuilds the image **on the NAS** and restarts the container. Nothing to copy.

Folder `/volume1/docker/tradeboard`:
- `app/` git clone of `release` (read-only deploy key `.deploy_key`, GitHub → repo → Settings → Deploy keys "BestNAS")
- `data/` boards, encrypted keys, audit trail — never touched by updates
- `.env` `APP_PASSWORD=…` (12+ characters), `ALLOWED_HOSTS=tradeboard.fouillard.synology.me`
- `deploy.log` what each update did

DSM pieces (one-time):
- Control Panel → Task Scheduler → **Tradeboard update** (root, every 5 minutes) = `bootstrap.sh` with the deploy key
- Control Panel → Login Portal → Advanced → Reverse Proxy: `https://tradeboard.fouillard.synology.me:8443` → `http://localhost:8790`

Roll back: `git push origin <good-commit>:release --force` (the NAS follows within 5 minutes).
Stop updates: disable the scheduled task. Stop the app: Container Manager → tradeboard → Stop.
