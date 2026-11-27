# Tradeboard on a Synology NAS

- Folder on the NAS: `/docker/tradeboard` (this repository's files, plus `data/` and `.env`).
- Container Manager → **Project** `tradeboard` → path `/docker/tradeboard`, compose file `deploy/synology/docker-compose.yml` copied to the folder root. The NAS builds the image.
- `.env` (not in git): `APP_PASSWORD=…` (12+ characters) and `ALLOWED_HOSTS=tradeboard.fouillard.synology.me`.
- Reverse proxy (Control Panel → Login Portal → Advanced → Reverse Proxy): HTTPS `tradeboard.fouillard.synology.me:8443` → HTTP `localhost:8790`, with the WebSocket custom headers.
- Update: upload the new files, then Project → Action → **Build** (rebuild) and start.
